(function (host) {
  "use strict";

  // What the word processor window counts for the 단어 수 dialog and the status bar: words, characters with and
  // without spaces, paragraphs and lines of the body (tables included) and, when asked, of the footnotes and
  // endnotes. The page header and footer, the review comments and the format marks are not text of the document.
  // Words are runs of non-space characters (the Word program counts the same way); a paragraph is a block with no block
  // inside it, so a table cell holding paragraphs counts its paragraphs, not itself.

  const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,.eo-doc-note-body";
  const ALL_SPACES = /[\s 　﻿]+/gu;
  const SKIPPED_INLINE = ["eo-note-ref", "eo-page-field", "eo-doc-note-num", "eo-blocked-external-image"];

  const tagOf = (el) => String(el?.tagName || "").toUpperCase();
  const isMeta = (el) => tagOf(el) === "FOOTER" || el.id === "hwp-manuscript-preview" || Boolean(el.dataset && (el.dataset.eoHf !== undefined || el.dataset.eoComments !== undefined));
  const isNotes = (el) => Boolean(el.dataset && el.dataset.eoNotes !== undefined);

  function inScope(el, root, includeNotes) {
    for (let cur = el; cur && cur !== root; cur = cur.parentElement) {
      if (isMeta(cur)) return false;
      if (!includeNotes && isNotes(cur)) return false;
    }
    return true;
  }

  // The text of one block: the text nodes of it, without the note numbers and page fields drawn inside it.
  function blockText(block) {
    let text = "";
    const walk = (node) => {
      if (node.nodeType === 3) {
        text += String(node.nodeValue || "");
        return;
      }
      if (node.nodeType !== 1 || SKIPPED_INLINE.some((name) => node.classList?.contains(name))) return;
      if (tagOf(node) === "BR") {
        text += "\n";
        return;
      }
      for (const child of node.childNodes || []) walk(child);
    };
    for (const child of block.childNodes || []) walk(child);
    return text;
  }

  // Rendered lines of a block: the distinct tops of its client rects; without layout, its text lines.
  function lineCount(block, text) {
    const range = block.ownerDocument?.createRange?.();
    if (range && typeof range.getClientRects === "function") {
      range.selectNodeContents(block);
      const tops = new Set();
      for (const rect of range.getClientRects?.() || []) if (rect.height > 0) tops.add(Math.round(rect.top));
      if (tops.size > 0) return tops.size;
    }
    return text.replace(/\n$/u, "").split("\n").length;
  }

  function measureBlock(block) {
    const text = blockText(block);
    const compact = text.replace(ALL_SPACES, "");
    return {
      text,
      charsWithSpaces: Array.from(text.replace(/\n/gu, "")).length,
      charsWithoutSpaces: Array.from(compact).length,
      words: text.split(ALL_SPACES).filter(Boolean).length,
    };
  }

  // A block's text-derived counts stay cached until a DOM mutation reaches it. The observer marks the
  // containing block and its block ancestors dirty, so the next count recomputes only what changed.
  const ROOT_CACHE = new WeakMap();

  function blockAncestorOf(node, root) {
    let el = node?.nodeType === 1 ? node : node?.parentElement;
    while (el && el !== root) {
      if (el.nodeType === 1 && el.matches?.(BLOCK_SELECTOR)) return el;
      el = el.parentElement;
    }
    return null;
  }

  function markBlockAndAncestors(state, block, root) {
    let cur = block;
    while (cur && cur !== root) {
      if (cur.nodeType === 1 && cur.matches?.(BLOCK_SELECTOR)) state.dirty.add(cur);
      cur = cur.parentElement;
    }
  }

  function invalidateRecord(state, record, root) {
    if (record.target !== root) {
      const block = blockAncestorOf(record.target, root);
      if (block) markBlockAndAncestors(state, block, root);
    }
    if (record.type === "childList" && record.addedNodes?.length) {
      for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.(BLOCK_SELECTOR)) markBlockAndAncestors(state, node, root);
        for (const child of Array.from(node.querySelectorAll?.(BLOCK_SELECTOR) || [])) markBlockAndAncestors(state, child, root);
      }
    }
  }

  const MAX_DEFERRED_RECORDS = 512;

  function flushDeferred(state, root) {
    if (state.fullReset) {
      state.entries = new WeakMap();
      state.dirty.clear();
      state.pendingRecords.length = 0;
      state.fullReset = false;
      return;
    }
    if (state.pendingRecords.length > 0) {
      const queued = state.pendingRecords.splice(0);
      for (const record of queued) invalidateRecord(state, record, root);
    }
  }

  function cacheFor(root) {
    const existing = ROOT_CACHE.get(root);
    if (existing) return existing;
    if (typeof host.MutationObserver !== "function") return null;
    const state = { entries: new WeakMap(), dirty: new Set(), observer: null, pendingRecords: [], fullReset: false };
    state.observer = new host.MutationObserver((records) => {
      const batch = host.__CONSORSOFFICE_DOC_BATCH__;
      if (batch?.isBatchActive?.(root)) {
        if (!state.fullReset) {
          if (state.pendingRecords.length + records.length > MAX_DEFERRED_RECORDS) {
            state.pendingRecords.length = 0;
            state.fullReset = true;
          } else {
            for (const record of records) state.pendingRecords.push(record);
          }
        }
        return;
      }
      for (const record of records) invalidateRecord(state, record, root);
    });
    // Only attributes that change the counted text or the in-scope check invalidate the cache.
    state.observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "id", "data-eo-hf", "data-eo-comments", "data-eo-notes"],
    });
    host.__CONSORSOFFICE_DOC_BATCH__?.onBatchEnd?.(root, () => {
      const pending = state.observer.takeRecords?.() || [];
      if (!state.fullReset && pending.length > 0) {
        if (state.pendingRecords.length + pending.length > MAX_DEFERRED_RECORDS) {
          state.pendingRecords.length = 0;
          state.fullReset = true;
        } else {
          for (const record of pending) state.pendingRecords.push(record);
        }
      }
      flushDeferred(state, root);
    });
    ROOT_CACHE.set(root, state);
    return state;
  }

  function count(root, options = {}) {
    const stats = { words: 0, charsWithSpaces: 0, charsWithoutSpaces: 0, paragraphs: 0, lines: 0 };
    if (!root?.querySelectorAll) return stats;
    const includeNotes = options.includeNotes !== false;
    let cache = null;
    if (root?.nodeType === 1) {
      cache = cacheFor(root);
      if (cache) {
        const pending = cache.observer.takeRecords?.() || [];
        if (pending.length > 0) {
          for (const record of pending) cache.pendingRecords.push(record);
        }
        flushDeferred(cache, root);
        if (cache.dirty.size > 0) {
          for (const block of cache.dirty) cache.entries.delete(block);
          cache.dirty.clear();
        }
      }
    }
    const allBlocks = Array.from(root.querySelectorAll(BLOCK_SELECTOR));
    const blockSet = new Set(allBlocks);
    const parentsWithBlocks = new Set();
    for (const block of allBlocks) {
      for (let cur = block.parentElement; cur && cur !== root; cur = cur.parentElement) {
        if (blockSet.has(cur)) parentsWithBlocks.add(cur);
      }
    }
    for (const block of allBlocks) {
      if (parentsWithBlocks.has(block) || !inScope(block, root, includeNotes)) continue;
      let metrics = cache?.entries.get(block);
      if (!metrics) {
        metrics = measureBlock(block);
        cache?.entries.set(block, metrics);
      }
      stats.paragraphs += 1;
      stats.charsWithSpaces += metrics.charsWithSpaces;
      stats.charsWithoutSpaces += metrics.charsWithoutSpaces;
      stats.words += metrics.words;
      stats.lines += options.lines === false ? 0 : lineCount(block, metrics.text);
    }
    return stats;
  }

  host.__CONSORSOFFICE_DOC_WORD_COUNT__ = { count };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
