(function (host) {
  "use strict";

  // Legacy storage-key migration from pre-rename `easyoffice.*` to `consorsoffice.*` (PD-535).
  // Runs synchronously in <head> before `theme.js` and exposes read-time + IndexedDB helpers so
  // existing user preferences, recovery drafts, recent colours, copilot threads, and templates are
  // preserved without overwriting newer `consorsoffice.*` data or losing data on storage write errors.

  const LEGACY_PREFIX = "easyoffice.";
  const CURRENT_PREFIX = "consorsoffice.";
  const DYNAMIC_AUTOSAVE_SUFFIX_PREFIX = "workspace.autosave.v1.";
  const RECOVERY_INDEX_SUFFIX = "workspace.recovery.index.v1";
  const DOC_DEFAULT_THEME_SUFFIX = "doc-default-theme";
  const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const ALLOWED_MODULES = new Set(["DOC", "PAGES", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"]);
  const MAX_SCAN_KEYS = 256;
  const MAX_MIGRATED_DYNAMIC_KEYS = 64;
  const MAX_VALUE_CHARS = 2 * 1024 * 1024;
  const MAX_BROWSER_RECOVERIES = 16;
  const MAX_IDB_MIGRATE_RECORDS = 256;

  const KNOWN_LOCAL_SUFFIXES = Object.freeze([
    "theme-mode",
    "recent-text-colors",
    "recent-fill-colors",
    "recent-font-colors",
    "copilot.ghost.v1",
    "copilot.prefs.v1",
    "copilot.next-question",
    "copilot.threads.v1",
    "doc-default-theme",
    "doc-options",
    "sheet-options",
    "slide-options",
    "doc.rulerShown",
    "sheet.error-check-rules",
    "sheet.recentFunctions",
    "sheet.aggMetrics",
    "sheet.formulaBarShown",
    "workspace.autosave.v1",
    "workspace.recovery.index.v1",
  ]);
  const KNOWN_SESSION_SUFFIXES = Object.freeze(["hwp.tabId"]);
  const ALLOWED_SUFFIX_SET = new Set([...KNOWN_LOCAL_SUFFIXES, ...KNOWN_SESSION_SUFFIXES]);

  const LEGACY_IDB_NAMES = Object.freeze({
    hwpAutosave: LEGACY_PREFIX + "hwp.autosave.v1",
    userTemplates: LEGACY_PREFIX + "user-templates.v1",
  });

  function isAllowedSuffix(suffix) {
    if (typeof suffix !== "string" || !suffix) return false;
    if (ALLOWED_SUFFIX_SET.has(suffix)) return true;
    if (suffix.startsWith(DYNAMIC_AUTOSAVE_SUFFIX_PREFIX)) {
      return SAFE_ID_RE.test(suffix.slice(DYNAMIC_AUTOSAVE_SUFFIX_PREFIX.length));
    }
    return false;
  }

  function transformLegacyValue(suffix, rawValue) {
    if (suffix !== DOC_DEFAULT_THEME_SUFFIX) return rawValue;
    try {
      const parsed = JSON.parse(rawValue);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawValue;
      let changed = false;
      if (parsed.id === "easyoffice") {
        parsed.id = "consorsoffice";
        changed = true;
      }
      if (parsed.colorId === "easyoffice") {
        parsed.colorId = "consorsoffice";
        changed = true;
      }
      if (parsed.name === "EasyOffice") {
        parsed.name = "ConsorsOffice";
        changed = true;
      }
      return changed ? JSON.stringify(parsed) : rawValue;
    } catch {
      return rawValue;
    }
  }

  function cleanRecoveryTitle(raw) {
    const cleaned = String(raw || "").replaceAll(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
    if (!cleaned) return "제목 없음";
    return Array.from(cleaned).slice(0, 128).join("");
  }

  function normalizeRecoveryMeta(raw) {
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
      title: cleanRecoveryTitle(raw.title),
      savedAt: Math.trunc(savedAt),
    };
  }

  function mergeRecoveryIndexes(existingRaw, legacyRaw) {
    let existing = [];
    let legacy = [];
    try {
      const p = JSON.parse(existingRaw);
      if (Array.isArray(p)) existing = p.map(normalizeRecoveryMeta).filter(Boolean);
    } catch {
      existing = [];
    }
    try {
      const p = JSON.parse(legacyRaw);
      if (Array.isArray(p)) legacy = p.map(normalizeRecoveryMeta).filter(Boolean);
    } catch {
      legacy = [];
    }
    const byId = new Map();
    for (const item of existing) byId.set(item.id, item);
    for (const item of legacy) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    const merged = [...byId.values()]
      .sort((a, b) => (b.savedAt - a.savedAt) || a.id.localeCompare(b.id))
      .slice(0, MAX_BROWSER_RECOVERIES);
    return JSON.stringify(merged);
  }

  function migrateSingleKey(storage, suffix) {
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return { status: "unavailable", value: null };
    }
    if (!isAllowedSuffix(suffix)) return { status: "rejected", value: null };

    const oldKey = LEGACY_PREFIX + suffix;
    const newKey = CURRENT_PREFIX + suffix;
    let legacyVal = null;
    let currentVal = null;
    try {
      legacyVal = storage.getItem(oldKey);
      currentVal = storage.getItem(newKey);
    } catch {
      return { status: "unavailable", value: null };
    }
    if (legacyVal === null || legacyVal === undefined) {
      return { status: "none", value: currentVal ?? null };
    }
    if (typeof legacyVal !== "string" || legacyVal.length > MAX_VALUE_CHARS) {
      return { status: "skipped-limit", value: currentVal ?? null };
    }

    if (currentVal !== null && currentVal !== undefined) {
      if (suffix === RECOVERY_INDEX_SUFFIX) {
        const merged = mergeRecoveryIndexes(currentVal, legacyVal);
        try {
          storage.setItem(newKey, merged);
        } catch {
          return { status: "write-failed", value: currentVal };
        }
        try { storage.removeItem?.(oldKey); } catch {}
        return { status: "merged", value: merged };
      }
      try { storage.removeItem?.(oldKey); } catch {}
      return { status: "kept-current", value: currentVal };
    }

    const migratedVal = transformLegacyValue(suffix, legacyVal);
    try {
      storage.setItem(newKey, migratedVal);
    } catch {
      // Keep legacy key untouched when storage write fails (e.g., quota exceeded).
      return { status: "write-failed", value: migratedVal };
    }
    try { storage.removeItem?.(oldKey); } catch {}
    return { status: "migrated", value: migratedVal };
  }

  function migrateWebStorage(storage, opts = {}) {
    const summary = { migrated: [], merged: [], keptCurrent: [], failed: [] };
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return summary;
    }
    const suffixes = Array.isArray(opts.suffixes) ? opts.suffixes : KNOWN_LOCAL_SUFFIXES;
    const includeDynamic = opts.includeDynamicAutosave !== false;

    const record = (suffix, res) => {
      if (res.status === "migrated") summary.migrated.push(suffix);
      else if (res.status === "merged") summary.merged.push(suffix);
      else if (res.status === "kept-current") summary.keptCurrent.push(suffix);
      else if (res.status === "write-failed") summary.failed.push(suffix);
    };

    for (const suffix of suffixes) {
      record(suffix, migrateSingleKey(storage, suffix));
    }

    if (includeDynamic && typeof storage.length === "number" && typeof storage.key === "function") {
      const prefix = LEGACY_PREFIX + DYNAMIC_AUTOSAVE_SUFFIX_PREFIX;
      const dynamicSuffixes = [];
      let totalKeys = 0;
      try {
        totalKeys = Math.min(storage.length, MAX_SCAN_KEYS);
        for (let i = 0; i < totalKeys; i += 1) {
          const key = storage.key(i);
          if (typeof key === "string" && key.startsWith(prefix)) {
            const id = key.slice(prefix.length);
            if (SAFE_ID_RE.test(id)) {
              dynamicSuffixes.push(DYNAMIC_AUTOSAVE_SUFFIX_PREFIX + id);
              if (dynamicSuffixes.length >= MAX_MIGRATED_DYNAMIC_KEYS) break;
            }
          }
        }
      } catch {
        // Ignore storage enumeration failure.
      }
      for (const suffix of dynamicSuffixes) {
        record(suffix, migrateSingleKey(storage, suffix));
      }
    }

    return summary;
  }

  function readStorageItem(storage, newKey) {
    if (!storage || typeof storage.getItem !== "function") return null;
    const isManagedKey = typeof newKey === "string" && newKey.startsWith(CURRENT_PREFIX);
    const suffix = isManagedKey ? newKey.slice(CURRENT_PREFIX.length) : "";
    const allowed = isManagedKey && isAllowedSuffix(suffix);

    if (allowed && suffix === RECOVERY_INDEX_SUFFIX) {
      if (typeof storage.setItem === "function") {
        const res = migrateSingleKey(storage, suffix);
        if (res.value !== null && res.value !== undefined) return res.value;
      } else {
        try {
          const cur = storage.getItem(newKey);
          const leg = storage.getItem(LEGACY_PREFIX + suffix);
          if (cur !== null && cur !== undefined && typeof leg === "string" && leg.length <= MAX_VALUE_CHARS) {
            return mergeRecoveryIndexes(cur, leg);
          }
          if (cur !== null && cur !== undefined) return cur;
          if (typeof leg === "string" && leg.length <= MAX_VALUE_CHARS) return leg;
        } catch {
          return null;
        }
      }
      return null;
    }

    try {
      const current = storage.getItem(newKey);
      if (current !== null && current !== undefined) return current;
    } catch {
      return null;
    }
    if (allowed) {
      if (typeof storage.setItem === "function") {
        const res = migrateSingleKey(storage, suffix);
        if (res.value !== null && res.value !== undefined) return res.value;
      } else {
        try {
          const leg = storage.getItem(LEGACY_PREFIX + suffix);
          if (typeof leg === "string" && leg.length <= MAX_VALUE_CHARS) {
            return transformLegacyValue(suffix, leg);
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  function removeStorageItem(storage, newKey) {
    if (!storage || typeof storage.removeItem !== "function") return;
    try { storage.removeItem(newKey); } catch {}
    if (typeof newKey === "string" && newKey.startsWith(CURRENT_PREFIX)) {
      const suffix = newKey.slice(CURRENT_PREFIX.length);
      if (isAllowedSuffix(suffix)) {
        try { storage.removeItem(LEGACY_PREFIX + suffix); } catch {}
      }
    }
  }

  function deleteDatabaseAsync(indexedDB, dbName) {
    if (!indexedDB || typeof indexedDB.deleteDatabase !== "function") {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(dbName);
        if (!req || typeof req !== "object") {
          resolve(true);
          return;
        }
        let settled = false;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        req.onsuccess = () => finish(true);
        req.onerror = () => finish(false);
        req.onblocked = () => finish(false);
      } catch {
        resolve(false);
      }
    });
  }

  function openExistingLegacyDb(indexedDB, legacyDbName, storeNames) {
    return new Promise((resolve) => {
      let createdEmpty = false;
      try {
        const req = indexedDB.open(legacyDbName);
        req.onupgradeneeded = (ev) => {
          if (!ev || ev.oldVersion === 0) createdEmpty = true;
        };
        req.onsuccess = () => {
          const db = req.result;
          const hasAny = storeNames.some((name) => db.objectStoreNames?.contains?.(name));
          if (createdEmpty || !hasAny) {
            try { db.close?.(); } catch {}
            if (createdEmpty) {
              deleteDatabaseAsync(indexedDB, legacyDbName).then(() => resolve(null));
              return;
            }
            resolve(null);
            return;
          }
          resolve(db);
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function readAllFromDb(db, storeNames, maxRecords) {
    const existingStores = storeNames.filter((name) => db.objectStoreNames?.contains?.(name));
    if (existingStores.length === 0) return Promise.resolve({ data: new Map(), truncated: false });
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(existingStores, "readonly");
        const out = new Map();
        let truncated = false;
        for (const name of existingStores) {
          const req = tx.objectStore(name).getAll();
          req.onsuccess = () => {
            const all = Array.isArray(req.result) ? req.result : [];
            if (all.length > maxRecords) truncated = true;
            out.set(name, all.slice(0, maxRecords));
          };
        }
        tx.oncomplete = () => resolve({ data: out, truncated });
        tx.onerror = () => reject(new Error("failed to read legacy IndexedDB"));
        tx.onabort = () => reject(new Error("aborted legacy IndexedDB read"));
      } catch (err) {
        reject(err);
      }
    });
  }

  function openTargetDb(indexedDB, newDbName, storeSpecs) {
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(newDbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const spec of storeSpecs) {
            if (!db.objectStoreNames?.contains?.(spec.name)) {
              db.createObjectStore(spec.name, { keyPath: spec.keyPath });
            }
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new Error("failed to open target IndexedDB"));
        req.onblocked = () => reject(new Error("blocked opening target IndexedDB"));
      } catch (err) {
        reject(err);
      }
    });
  }

  async function migrateIndexedDb(indexedDB, legacyDbName, newDbName, storeSpecs, opts = {}) {
    const result = { migrated: 0, keptCurrent: 0, deletedLegacy: false, skipped: false };
    if (!indexedDB || typeof indexedDB.open !== "function" || !Array.isArray(storeSpecs) || storeSpecs.length === 0) {
      result.skipped = true;
      return result;
    }
    const maxRecords = Number.isInteger(opts.maxRecords) && opts.maxRecords > 0
      ? Math.min(opts.maxRecords, MAX_IDB_MIGRATE_RECORDS)
      : MAX_IDB_MIGRATE_RECORDS;
    const storeNames = storeSpecs.map((s) => s.name);

    if (typeof indexedDB.databases === "function") {
      try {
        const dbs = await indexedDB.databases();
        if (Array.isArray(dbs) && !dbs.some((entry) => entry && entry.name === legacyDbName)) {
          result.skipped = true;
          return result;
        }
      } catch {
        // Fall through to open probe when databases() is restricted.
      }
    }

    const legacyDb = await openExistingLegacyDb(indexedDB, legacyDbName, storeNames);
    if (!legacyDb) {
      result.skipped = true;
      return result;
    }

    let readResult;
    try {
      readResult = await readAllFromDb(legacyDb, storeNames, maxRecords);
    } catch {
      try { legacyDb.close?.(); } catch {}
      result.skipped = true;
      return result;
    }
    try { legacyDb.close?.(); } catch {}

    const { data: legacyData, truncated } = readResult;
    let totalRows = 0;
    for (const rows of legacyData.values()) totalRows += rows.length;
    if (totalRows === 0) {
      result.deletedLegacy = await deleteDatabaseAsync(indexedDB, legacyDbName);
      return result;
    }

    let targetDb = null;
    try {
      targetDb = await openTargetDb(indexedDB, newDbName, storeSpecs);
      const specByName = new Map(storeSpecs.map((s) => [s.name, s]));
      const activeStores = [...legacyData.keys()].filter((name) => targetDb.objectStoreNames?.contains?.(name));
      if (activeStores.length > 0) {
        const committed = await new Promise((resolve, reject) => {
          let txMigrated = 0;
          let txKept = 0;
          const tx = targetDb.transaction(activeStores, "readwrite");
          for (const name of activeStores) {
            const spec = specByName.get(name);
            const store = tx.objectStore(name);
            for (const row of legacyData.get(name) || []) {
              const key = row && spec ? row[spec.keyPath] : undefined;
              if (key === undefined || key === null) continue;
              const getReq = store.get(key);
              getReq.onsuccess = () => {
                if (getReq.result === undefined) {
                  store.put(row);
                  txMigrated += 1;
                } else {
                  txKept += 1;
                }
              };
            }
          }
          tx.oncomplete = () => resolve({ migrated: txMigrated, keptCurrent: txKept });
          tx.onerror = () => reject(new Error("failed to commit IndexedDB migration"));
          tx.onabort = () => reject(new Error("aborted IndexedDB migration"));
        });
        result.migrated = committed.migrated;
        result.keptCurrent = committed.keptCurrent;
      }
      try { targetDb.close?.(); } catch {}
      targetDb = null;
      if (!truncated) {
        result.deletedLegacy = await deleteDatabaseAsync(indexedDB, legacyDbName);
      }
      return result;
    } catch {
      if (targetDb) {
        try { targetDb.close?.(); } catch {}
      }
      return result;
    }
  }

  function runStartupMigration(targetHost = host) {
    let local = { migrated: [], merged: [], keptCurrent: [], failed: [] };
    let session = { migrated: [], merged: [], keptCurrent: [], failed: [] };
    try {
      if (targetHost?.localStorage) {
        local = migrateWebStorage(targetHost.localStorage, {
          suffixes: KNOWN_LOCAL_SUFFIXES,
          includeDynamicAutosave: true,
        });
      }
    } catch {
      // Blocked storage in opaque-origin frames stays a silent no-op.
    }
    try {
      if (targetHost?.sessionStorage) {
        session = migrateWebStorage(targetHost.sessionStorage, {
          suffixes: KNOWN_SESSION_SUFFIXES,
          includeDynamicAutosave: false,
        });
      }
    } catch {
      // Blocked sessionStorage stays a silent no-op.
    }
    return { local, session };
  }

  runStartupMigration(host);

  host.__CONSORSOFFICE_STORAGE_MIGRATION__ = Object.freeze({
    LEGACY_PREFIX,
    CURRENT_PREFIX,
    KNOWN_LOCAL_SUFFIXES,
    KNOWN_SESSION_SUFFIXES,
    LEGACY_IDB_NAMES,
    migrateWebStorage,
    readStorageItem,
    removeStorageItem,
    migrateIndexedDb,
    runStartupMigration,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
