(function (host) {
  "use strict";

  // Managed-window recovery index and snapshot metadata helpers (PD-494).
  // Keeps `--serve` / browser fallback storage bounded under one index key so multi-window
  // records stay isolated yet discoverable from the start screen and never leak forever.

  const AUTOSAVE_STORAGE_KEY = "consorsoffice.workspace.autosave.v1";
  const RECOVERY_INDEX_KEY = "consorsoffice.workspace.recovery.index.v1";
  const MAX_BROWSER_RECOVERIES = 16;
  const RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_TITLE_CHARS = 128;
  const DEFAULT_TITLE = "제목 없음";
  const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const ALLOWED_MODULES = new Set(["DOC", "PAGES", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"]);
  const STORAGE_ITEM_PREFIX = AUTOSAVE_STORAGE_KEY + ".";

  function safeKeyForId(id) {
    return SAFE_ID_RE.test(String(id || "")) ? STORAGE_ITEM_PREFIX + id : "";
  }

  function cleanTitle(raw) {
    const cleaned = String(raw || "").replaceAll(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
    if (!cleaned) return DEFAULT_TITLE;
    return Array.from(cleaned).slice(0, MAX_TITLE_CHARS).join("");
  }

  function normalizeMeta(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    const mod = String(raw.module || "").trim().toUpperCase();
    const savedAt = Number(raw.savedAt);
    if (!SAFE_ID_RE.test(id) || !ALLOWED_MODULES.has(mod) || !Number.isFinite(savedAt) || savedAt <= 0) {
      return null;
    }
    return {
      id,
      module: mod,
      title: cleanTitle(raw.title),
      savedAt: Math.trunc(savedAt),
    };
  }

  function readManagedItem(storage, key) {
    if (!storage) return null;
    const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
    return mig?.readStorageItem ? mig.readStorageItem(storage, key) : storage.getItem(key);
  }

  function removeManagedItem(storage, key) {
    if (!storage) return;
    const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
    if (mig?.removeStorageItem) mig.removeStorageItem(storage, key);
    else storage.removeItem?.(key);
  }

  function readIndexArray(storage) {
    if (!storage) return [];
    try {
      const raw = readManagedItem(storage, RECOVERY_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(normalizeMeta).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  function writeIndexArray(storage, entries) {
    if (!storage) return;
    try {
      if (entries.length === 0) removeManagedItem(storage, RECOVERY_INDEX_KEY);
      else storage.setItem(RECOVERY_INDEX_KEY, JSON.stringify(entries));
    } catch {
      // Ignore quota errors on cleanup writes.
    }
  }

  function sweepLegacyKeys(storage, indexedIds, entries, nowMs) {
    if (!storage || typeof storage.length !== "number" || typeof storage.key !== "function") return;
    const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
    if (mig?.migrateWebStorage) {
      try { mig.migrateWebStorage(storage, { suffixes: [], includeDynamicAutosave: true }); } catch {}
    }
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      if (!key.startsWith(STORAGE_ITEM_PREFIX)) continue;
      const id = key.slice(STORAGE_ITEM_PREFIX.length);
      if (!SAFE_ID_RE.test(id)) {
        try { storage.removeItem(key); } catch {}
        continue;
      }
      if (indexedIds.has(id)) continue;
      try {
        const rec = JSON.parse(storage.getItem(key) || "null");
        const savedAt = Number(rec?.savedAt);
        const rawMod = String(rec?.snapshot?.activeModule || "DOC").toUpperCase();
        const mod = rawMod === "DOC" && rec?.snapshot?.docTabs?.DOC?.layoutStyle?.eoDocFlavor === "pages" ? "PAGES" : rawMod;
        if (!rec || rec.dirty !== true || !Number.isFinite(savedAt) || nowMs - savedAt > RECOVERY_MAX_AGE_MS || !ALLOWED_MODULES.has(mod)) {
          storage.removeItem(key);
          continue;
        }
        const meta = normalizeMeta({ id, module: mod, title: rec.titles?.[mod] || rec.titles?.DOC || DEFAULT_TITLE, savedAt });
        if (meta) {
          indexedIds.add(id);
          entries.push(meta);
        }
      } catch {
        try { storage.removeItem(key); } catch {}
      }
    }
  }

  function pruneEntries(storage, candidates, nowMs, validateSnapshot, maxCount = MAX_BROWSER_RECOVERIES) {
    const seen = new Set();
    const kept = [];
    const sorted = [...candidates].sort((a, b) => (b.savedAt - a.savedAt) || a.id.localeCompare(b.id));
    for (const meta of sorted) {
      if (seen.has(meta.id)) continue;
      const itemKey = safeKeyForId(meta.id);
      if (!itemKey) continue;
      const expired = nowMs - meta.savedAt > RECOVERY_MAX_AGE_MS;
      let valid = !expired;
      if (valid && storage) {
        try {
          const raw = readManagedItem(storage, itemKey);
          if (!raw) valid = false;
          else if (typeof validateSnapshot === "function") {
            const parsed = JSON.parse(raw);
            valid = parsed?.dirty === true && validateSnapshot(parsed.snapshot);
          }
        } catch {
          valid = false;
        }
      }
      if (!valid || kept.length >= maxCount) {
        try { removeManagedItem(storage, itemKey); } catch {}
        continue;
      }
      seen.add(meta.id);
      kept.push(meta);
    }
    return kept;
  }

  function pruneAndStoreBrowserRecord(storage, rawMeta, serializedPayload, nowMs = Date.now(), replaceId = "") {
    const meta = normalizeMeta(rawMeta);
    const key = meta ? safeKeyForId(meta.id) : "";
    if (!storage || !meta || !key) return false;
    const cleanReplaceId = SAFE_ID_RE.test(String(replaceId || "")) && replaceId !== meta.id ? String(replaceId) : "";
    const existing = readIndexArray(storage).filter((entry) => entry.id !== meta.id && entry.id !== cleanReplaceId);
    const seen = new Set(existing.map((entry) => entry.id));
    seen.add(meta.id);
    if (cleanReplaceId) seen.add(cleanReplaceId);
    sweepLegacyKeys(storage, seen, existing, nowMs);
    const kept = pruneEntries(storage, existing, nowMs, undefined, MAX_BROWSER_RECOVERIES - 1);
    storage.setItem(key, serializedPayload);
    if (cleanReplaceId) {
      try { removeManagedItem(storage, safeKeyForId(cleanReplaceId)); } catch {}
    }
    const next = [meta, ...kept].sort((a, b) => (b.savedAt - a.savedAt) || a.id.localeCompare(b.id));
    writeIndexArray(storage, next);
    return true;
  }

  function removeBrowserRecord(storage, rawId) {
    const id = String(rawId || "").trim();
    const key = safeKeyForId(id);
    if (!storage || !key) return false;
    try { removeManagedItem(storage, key); } catch {}
    const next = readIndexArray(storage).filter((entry) => entry.id !== id);
    writeIndexArray(storage, next);
    return true;
  }

  function listBrowserRecoveries(storage, validateSnapshot, nowMs = Date.now()) {
    if (!storage) return [];
    const list = readIndexArray(storage);
    const seen = new Set(list.map((entry) => entry.id));
    sweepLegacyKeys(storage, seen, list, nowMs);
    const pruned = pruneEntries(storage, list, nowMs, validateSnapshot);
    writeIndexArray(storage, pruned);
    return pruned;
  }

  function readBrowserRecovery(storage, rawId) {
    const key = safeKeyForId(String(rawId || "").trim());
    if (!storage || !key) return null;
    try {
      const raw = readManagedItem(storage, key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function formatSavedAt(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return "";
    const d = new Date(n);
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  host.__CONSORSOFFICE_WORKSPACE_RECOVERY__ = {
    AUTOSAVE_STORAGE_KEY,
    RECOVERY_INDEX_KEY,
    MAX_BROWSER_RECOVERIES,
    RECOVERY_MAX_AGE_MS,
    cleanTitle,
    normalizeMeta,
    pruneAndStoreBrowserRecord,
    removeBrowserRecord,
    listBrowserRecoveries,
    readBrowserRecovery,
    formatSavedAt,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
