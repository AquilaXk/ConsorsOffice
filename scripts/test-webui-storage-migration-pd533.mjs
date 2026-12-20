import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

function makeMemoryStorage(initial = {}, { failSet = false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (failSet) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeFakeIndexedDb(initialDbs = {}, opts = {}) {
  // dbName -> Map(storeName -> { keyPath, rows: Map(key -> row) })
  const dbs = new Map();
  for (const [dbName, stores] of Object.entries(initialDbs)) {
    const storeMap = new Map();
    for (const [storeName, spec] of Object.entries(stores)) {
      const rows = new Map();
      for (const row of spec.rows || []) {
        rows.set(row[spec.keyPath], structuredClone(row));
      }
      storeMap.set(storeName, { keyPath: spec.keyPath, rows });
    }
    dbs.set(dbName, storeMap);
  }

  function makeDbHandle(dbName) {
    const storeMap = dbs.get(dbName);
    return {
      name: dbName,
      objectStoreNames: {
        contains: (name) => storeMap.has(name),
      },
      createObjectStore(name, { keyPath }) {
        if (!storeMap.has(name)) storeMap.set(name, { keyPath, rows: new Map() });
        return {};
      },
      transaction(names, mode) {
        const tx = { oncomplete: null, onerror: null, onabort: null };
        const pending = [];
        const snapshot = mode === "readwrite"
          ? new Map(Array.from(storeMap.entries()).map(([k, v]) => [k, { keyPath: v.keyPath, rows: new Map(v.rows) }]))
          : null;
        const flush = () => {
          while (pending.length > 0) {
            const fn = pending.shift();
            fn();
          }
          if (mode === "readwrite" && opts.abortWriteTx) {
            if (snapshot) {
              storeMap.clear();
              for (const [k, v] of snapshot.entries()) storeMap.set(k, v);
            }
            tx.onabort?.();
            return;
          }
          tx.oncomplete?.();
        };
        queueMicrotask(flush);
        tx.objectStore = (storeName) => {
          const store = storeMap.get(storeName);
          if (!store) throw new Error(`missing store ${storeName}`);
          return {
            getAll() {
              const req = { result: null, onsuccess: null, onerror: null };
              pending.push(() => {
                req.result = Array.from(store.rows.values()).map((r) => structuredClone(r));
                req.onsuccess?.();
              });
              return req;
            },
            get(key) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              pending.push(() => {
                const hit = store.rows.get(key);
                req.result = hit === undefined ? undefined : structuredClone(hit);
                req.onsuccess?.();
              });
              return req;
            },
            put(row) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              pending.push(() => {
                store.rows.set(row[store.keyPath], structuredClone(row));
                req.onsuccess?.();
              });
              return req;
            },
            delete(key) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              pending.push(() => {
                store.rows.delete(key);
                req.onsuccess?.();
              });
              return req;
            },
          };
        };
        return tx;
      },
      close() {},
    };
  }

  return {
    async databases() {
      return Array.from(dbs.keys()).map((name) => ({ name, version: 1 }));
    },
    open(dbName, version) {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        const existed = dbs.has(dbName);
        if (!existed) dbs.set(dbName, new Map());
        const handle = makeDbHandle(dbName);
        req.result = handle;
        if (!existed || version === 1) {
          if (!existed) req.onupgradeneeded?.({ oldVersion: 0 });
        }
        req.onsuccess?.();
      });
      return req;
    },
    deleteDatabase(dbName) {
      const req = { onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        if (opts.failDelete) {
          req.onerror?.();
          return;
        }
        dbs.delete(dbName);
        req.onsuccess?.();
      });
      return req;
    },
    hasDb(dbName) {
      return dbs.has(dbName);
    },
    readStore(dbName, storeName) {
      const store = dbs.get(dbName)?.get(storeName);
      return store ? Array.from(store.rows.values()) : [];
    },
  };
}

test("PD-535: boot migrates all legacy easyoffice.* localStorage and sessionStorage keys into live UI modules", async () => {
  const legacyDocTheme = {
    id: "easyoffice",
    name: "EasyOffice",
    colorId: "easyoffice",
    colors: ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"],
    majorFont: "맑은 고딕",
    minorFont: "맑은 고딕",
    styleSet: "modern",
    paraSpacing: "open",
    effect: "office",
  };
  const legacyStorage = makeMemoryStorage({
    "easyoffice.theme-mode": "dark",
    "easyoffice.recent-text-colors": JSON.stringify(["#112233", "#445566"]),
    "easyoffice.recent-fill-colors": JSON.stringify(["#abcdef"]),
    "easyoffice.recent-font-colors": JSON.stringify(["#fedcba"]),
    "easyoffice.copilot.ghost.v1": "on",
    "easyoffice.copilot.prefs.v1": JSON.stringify({ activeProvider: "openai", activeModel: "gpt-4o" }),
    "easyoffice.copilot.next-question": "1",
    "easyoffice.copilot.threads.v1": JSON.stringify([{ id: "th-1", module: "DOC", title: "이전 대화", updatedAt: 1700000000000, messages: [{ id: "u1", role: "user", text: "안녕", at: 1700000000000 }] }]),
    "easyoffice.doc-default-theme": JSON.stringify(legacyDocTheme),
    "easyoffice.doc-options": JSON.stringify({ userName: "홍길동", rulerUnit: "mm", autoRecoverMinutes: 15 }),
    "easyoffice.sheet-options": JSON.stringify({ defaultFontSizePt: 14, calcMode: "manual", userName: "김철수" }),
    "easyoffice.slide-options": JSON.stringify({ defaultAspect: "4:3", endWithBlackSlide: true, userName: "이영희" }),
    "easyoffice.doc.rulerShown": "1",
    "easyoffice.sheet.error-check-rules": JSON.stringify({ evalError: true, inconsistent: false, numberAsText: true, omittedAdjacent: false }),
    "easyoffice.sheet.recentFunctions": JSON.stringify(["SUM", "XLOOKUP"]),
    "easyoffice.sheet.aggMetrics": JSON.stringify(["sum", "avg"]),
    "easyoffice.sheet.formulaBarShown": "0",
    "easyoffice.workspace.autosave.v1": JSON.stringify({ version: 1, dirty: true, savedAt: 1700000000000 }),
    "easyoffice.workspace.recovery.index.v1": JSON.stringify([{ id: "win-1", module: "DOC", title: "임시 문서", savedAt: 1700000000000 }]),
    "easyoffice.workspace.autosave.v1.win-1": JSON.stringify({ version: 1, dirty: true, savedAt: 1700000000000 }),
    // Invalid dynamic ID must be ignored (Fail-Closed)
    "easyoffice.workspace.autosave.v1.../evil": "bad",
  });
  const legacySession = makeMemoryStorage({
    "easyoffice.hwp.tabId": "hwp-legacy-tab-42",
  });

  const ui = await createWorkspaceHarness({
    localStorage: legacyStorage,
    sessionStorage: legacySession,
  });

  // 1) Every known key migrated to consorsoffice.* and legacy key removed
  const dumped = legacyStorage.dump();
  for (const suffix of ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__.KNOWN_LOCAL_SUFFIXES) {
    assert.ok(Object.hasOwn(dumped, `consorsoffice.${suffix}`), `expected consorsoffice.${suffix}`);
    assert.equal(Object.hasOwn(dumped, `easyoffice.${suffix}`), false, `expected easyoffice.${suffix} removed`);
  }
  assert.ok(Object.hasOwn(dumped, "consorsoffice.workspace.autosave.v1.win-1"));
  assert.equal(Object.hasOwn(dumped, "easyoffice.workspace.autosave.v1.win-1"), false);
  // Hostile dynamic ID was NOT migrated
  assert.equal(Object.hasOwn(dumped, "consorsoffice.workspace.autosave.v1.../evil"), false);

  // 2) sessionStorage migrated
  assert.equal(legacySession.getItem("consorsoffice.hwp.tabId"), "hwp-legacy-tab-42");
  assert.equal(legacySession.getItem("easyoffice.hwp.tabId"), null);

  // 3) Live UI modules reflect migrated user data immediately
  assert.equal(ui.document.documentElement.dataset.themeMode, "dark");
  assert.equal(ui.document.documentElement.dataset.themeEffective, "dark");
  const migratedTheme = JSON.parse(legacyStorage.getItem("consorsoffice.doc-default-theme"));
  assert.equal(migratedTheme.id, "consorsoffice");
  assert.equal(migratedTheme.colorId, "consorsoffice");
  assert.equal(migratedTheme.name, "ConsorsOffice");
  assert.equal(ui.host.__CONSORSOFFICE_DOC_OPTIONS__.userName(), "홍길동");
  assert.equal(ui.host.__CONSORSOFFICE_DOC_OPTIONS__.rulerUnit(), "mm");
  assert.equal(ui.host.__CONSORSOFFICE_DOC_OPTIONS__.autoRecoverMinutes(), 15);
  assert.equal(ui.host.__CONSORSOFFICE_DOC_DESIGN__.loadDefaultTheme().id, "consorsoffice");
  assert.equal(ui.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions().defaultFontSizePt, 14);
  assert.equal(ui.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions().defaultAspect, "4:3");
});

test("PD-535: existing consorsoffice.* values are never overwritten, recovery indexes merge, and stale legacy keys are cleaned", async () => {
  const storage = makeMemoryStorage({
    "consorsoffice.theme-mode": "light",
    "easyoffice.theme-mode": "dark",
    "consorsoffice.workspace.recovery.index.v1": JSON.stringify([
      { id: "new-win", module: "SHEET", title: "새 시트", savedAt: 2000 },
    ]),
    "easyoffice.workspace.recovery.index.v1": JSON.stringify([
      { id: "new-win", module: "SHEET", title: "구 시트", savedAt: 1000 },
      { id: "old-win", module: "DOC", title: "구 문서", savedAt: 1500 },
    ]),
  });

  const ui = await createWorkspaceHarness({ localStorage: storage });

  assert.equal(storage.getItem("consorsoffice.theme-mode"), "light");
  assert.equal(storage.getItem("easyoffice.theme-mode"), null);
  assert.equal(ui.document.documentElement.dataset.themeMode, "light");

  const mergedIndex = JSON.parse(storage.getItem("consorsoffice.workspace.recovery.index.v1"));
  assert.deepEqual(
    mergedIndex.map((e) => [e.id, e.title]),
    [
      ["new-win", "새 시트"],
      ["old-win", "구 문서"],
    ],
  );
  assert.equal(storage.getItem("easyoffice.workspace.recovery.index.v1"), null);
});

test("PD-535: QuotaExceededError during migration preserves legacy key without data loss and readStorageItem still returns value", async () => {
  const storage = makeMemoryStorage(
    { "easyoffice.theme-mode": "dark" },
    { failSet: true },
  );
  const ui = await createWorkspaceHarness();
  const mig = ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__;

  const summary = mig.migrateWebStorage(storage);
  assert.deepEqual(summary.failed, ["theme-mode"]);
  assert.equal(storage.getItem("easyoffice.theme-mode"), "dark", "legacy key must stay intact on write failure");
  assert.equal(storage.getItem("consorsoffice.theme-mode"), null);
  assert.equal(mig.readStorageItem(storage, "consorsoffice.theme-mode"), "dark");
});

test("PD-535: late-injected storage in readStorageItem migrates on first read", async () => {
  const ui = await createWorkspaceHarness();
  const mig = ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__;
  const lateStorage = makeMemoryStorage({
    "easyoffice.copilot.prefs.v1": JSON.stringify({ activeProvider: "anthropic", activeModel: "claude-sonnet" }),
  });

  const raw = mig.readStorageItem(lateStorage, "consorsoffice.copilot.prefs.v1");
  assert.equal(JSON.parse(raw).activeProvider, "anthropic");
  assert.equal(lateStorage.getItem("easyoffice.copilot.prefs.v1"), null);
  assert.equal(JSON.parse(lateStorage.getItem("consorsoffice.copilot.prefs.v1")).activeModel, "claude-sonnet");
});

test("PD-535: IndexedDB migration preserves HWP autosave and user templates without overwriting newer records", async () => {
  const ui = await createWorkspaceHarness();
  const mig = ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__;

  // 1) HWP autosave: legacy DB has tab-1 and tab-2; new DB already has tab-1 (newer)
  const idb = makeFakeIndexedDb({
    "easyoffice.hwp.autosave.v1": {
      records: {
        keyPath: "tabId",
        rows: [
          { tabId: "tab-1", fileName: "old.hwp", format: "hwp", savedAt: 100, size: 4, bytes: new Uint8Array([1, 2, 3, 4]) },
          { tabId: "tab-2", fileName: "legacy.hwpx", format: "hwpx", savedAt: 200, size: 3, bytes: new Uint8Array([5, 6, 7]) },
        ],
      },
      meta: {
        keyPath: "tabId",
        rows: [
          { tabId: "tab-1", fileName: "old.hwp", savedAt: 100, size: 4 },
          { tabId: "tab-2", fileName: "legacy.hwpx", savedAt: 200, size: 3 },
        ],
      },
    },
    "consorsoffice.hwp.autosave.v1": {
      records: {
        keyPath: "tabId",
        rows: [{ tabId: "tab-1", fileName: "new.hwp", format: "hwp", savedAt: 999, size: 2, bytes: new Uint8Array([9, 9]) }],
      },
      meta: {
        keyPath: "tabId",
        rows: [{ tabId: "tab-1", fileName: "new.hwp", savedAt: 999, size: 2 }],
      },
    },
    "easyoffice.user-templates.v1": {
      templates: {
        keyPath: "id",
        rows: [{ id: "0123456789abcdef", name: "보고서", format: "template", bytes: 12, updatedAt: 500, base64: "AAAA" }],
      },
    },
  });

  const hwpRes = await mig.migrateIndexedDb(
    idb,
    mig.LEGACY_IDB_NAMES.hwpAutosave,
    "consorsoffice.hwp.autosave.v1",
    [
      { name: "records", keyPath: "tabId" },
      { name: "meta", keyPath: "tabId" },
    ],
  );
  assert.equal(hwpRes.migrated, 2); // tab-2 in records + meta
  assert.equal(hwpRes.keptCurrent, 2); // tab-1 kept in records + meta
  assert.equal(hwpRes.deletedLegacy, true);
  assert.equal(idb.hasDb("easyoffice.hwp.autosave.v1"), false);

  const records = idb.readStore("consorsoffice.hwp.autosave.v1", "records");
  assert.equal(records.find((r) => r.tabId === "tab-1")?.fileName, "new.hwp");
  assert.equal(records.find((r) => r.tabId === "tab-2")?.fileName, "legacy.hwpx");

  // 2) User templates IndexedDB migration
  const tplRes = await mig.migrateIndexedDb(
    idb,
    mig.LEGACY_IDB_NAMES.userTemplates,
    "consorsoffice.user-templates.v1",
    [{ name: "templates", keyPath: "id" }],
  );
  assert.equal(tplRes.migrated, 1);
  assert.equal(tplRes.deletedLegacy, true);
  assert.equal(idb.hasDb("easyoffice.user-templates.v1"), false);
  const templates = idb.readStore("consorsoffice.user-templates.v1", "templates");
  assert.equal(templates.length, 1);
  assert.equal(templates[0].name, "보고서");

  // 3) Non-existent legacy DB is a clean skip that does NOT create an empty legacy DB
  const emptyIdb = makeFakeIndexedDb({});
  const skipRes = await mig.migrateIndexedDb(
    emptyIdb,
    mig.LEGACY_IDB_NAMES.userTemplates,
    "consorsoffice.user-templates.v1",
    [{ name: "templates", keyPath: "id" }],
  );
  assert.equal(skipRes.skipped, true);
  assert.equal(emptyIdb.hasDb("easyoffice.user-templates.v1"), false);
});

test("PD-533: workspace-recovery preserves and removes late-injected or quota-failed legacy dynamic recovery records", async () => {
  const ui = await createWorkspaceHarness();
  const rec = ui.host.__CONSORSOFFICE_WORKSPACE_RECOVERY__;
  const mig = ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__;
  const now = 1_700_000_000_000;
  const payload = JSON.stringify({
    version: 1,
    dirty: true,
    savedAt: now,
    titles: { DOC: "복구 문서" },
    snapshot: { activeModule: "DOC" },
  });

  // 1) Late-injected storage with both current and legacy recovery indexes + legacy dynamic payload + unindexed legacy payload
  const late = makeMemoryStorage({
    "consorsoffice.workspace.recovery.index.v1": JSON.stringify([
      { id: "cur-1", module: "SHEET", title: "신규 시트", savedAt: now + 100 },
    ]),
    "consorsoffice.workspace.autosave.v1.cur-1": JSON.stringify({
      version: 1,
      dirty: true,
      savedAt: now + 100,
      titles: { SHEET: "신규 시트" },
      snapshot: { activeModule: "SHEET" },
    }),
    "easyoffice.workspace.recovery.index.v1": JSON.stringify([
      { id: "leg-1", module: "DOC", title: "구 문서", savedAt: now },
    ]),
    "easyoffice.workspace.autosave.v1.leg-1": payload,
    "easyoffice.workspace.autosave.v1.leg-orphan": JSON.stringify({
      version: 1,
      dirty: true,
      savedAt: now - 50,
      titles: { DOC: "미인덱스 구 문서" },
      snapshot: { activeModule: "DOC" },
    }),
  });

  const listed = rec.listBrowserRecoveries(late, () => true, now + 1_000);
  assert.deepEqual(
    listed.map((e) => e.id),
    ["cur-1", "leg-1", "leg-orphan"],
  );
  assert.equal(rec.readBrowserRecovery(late, "leg-1")?.titles?.DOC, "복구 문서");
  assert.equal(late.getItem("easyoffice.workspace.recovery.index.v1"), null);
  assert.equal(late.getItem("easyoffice.workspace.autosave.v1.leg-1"), null);

  // 2) QuotaExceededError leaves legacy dynamic payload intact; list/read still see it and remove clears legacy key too
  const quotaStorage = makeMemoryStorage(
    {
      "easyoffice.workspace.recovery.index.v1": JSON.stringify([
        { id: "win-q", module: "DOC", title: "쿼터 문서", savedAt: now },
      ]),
      "easyoffice.workspace.autosave.v1.win-q": payload,
    },
    { failSet: true },
  );
  const qListed = rec.listBrowserRecoveries(quotaStorage, () => true, now + 1_000);
  assert.deepEqual(qListed.map((e) => e.id), ["win-q"]);
  assert.equal(rec.readBrowserRecovery(quotaStorage, "win-q")?.titles?.DOC, "복구 문서");

  rec.removeBrowserRecord(quotaStorage, "win-q");
  assert.equal(quotaStorage.getItem("easyoffice.workspace.autosave.v1.win-q"), null);
  assert.equal(quotaStorage.getItem("easyoffice.workspace.recovery.index.v1"), null);
  assert.equal(rec.readBrowserRecovery(quotaStorage, "win-q"), null);

  // 3) Read-only storage (no setItem) still returns normalized legacy values via readStorageItem
  const roMap = new Map([
    ["easyoffice.theme-mode", "dark"],
    ["easyoffice.doc-default-theme", JSON.stringify({ id: "easyoffice", name: "EasyOffice", colorId: "easyoffice" })],
  ]);
  const roStorage = { getItem: (k) => (roMap.has(k) ? roMap.get(k) : null) };
  assert.equal(mig.readStorageItem(roStorage, "consorsoffice.theme-mode"), "dark");
  assert.equal(JSON.parse(mig.readStorageItem(roStorage, "consorsoffice.doc-default-theme")).id, "consorsoffice");
});

test("PD-533: IndexedDB migration reports accurate counters on abort, respects async delete errors, and preserves legacy DB when truncated", async () => {
  const ui = await createWorkspaceHarness();
  const mig = ui.sandbox.__CONSORSOFFICE_STORAGE_MIGRATION__;
  const baseRows = [
    { id: "0123456789abcdef", name: "A", format: "template", bytes: 4, updatedAt: 100, base64: "AAAA" },
    { id: "fedcba9876543210", name: "B", format: "template", bytes: 4, updatedAt: 200, base64: "BBBB" },
  ];

  // 1) Aborted write transaction must report 0 migrated and keep legacy DB untouched
  const abortIdb = makeFakeIndexedDb(
    { "easyoffice.user-templates.v1": { templates: { keyPath: "id", rows: baseRows } } },
    { abortWriteTx: true },
  );
  const abortRes = await mig.migrateIndexedDb(
    abortIdb,
    mig.LEGACY_IDB_NAMES.userTemplates,
    "consorsoffice.user-templates.v1",
    [{ name: "templates", keyPath: "id" }],
  );
  assert.equal(abortRes.migrated, 0);
  assert.equal(abortRes.keptCurrent, 0);
  assert.equal(abortRes.deletedLegacy, false);
  assert.equal(abortIdb.hasDb("easyoffice.user-templates.v1"), true);

  // 2) Failed async deleteDatabase reports deletedLegacy: false
  const failDelIdb = makeFakeIndexedDb(
    { "easyoffice.user-templates.v1": { templates: { keyPath: "id", rows: [baseRows[0]] } } },
    { failDelete: true },
  );
  const failDelRes = await mig.migrateIndexedDb(
    failDelIdb,
    mig.LEGACY_IDB_NAMES.userTemplates,
    "consorsoffice.user-templates.v1",
    [{ name: "templates", keyPath: "id" }],
  );
  assert.equal(failDelRes.migrated, 1);
  assert.equal(failDelRes.deletedLegacy, false);
  assert.equal(failDelIdb.hasDb("easyoffice.user-templates.v1"), true);

  // 3) Truncated read (maxRecords < row count) migrates bounded slice without deleting legacy DB
  const truncIdb = makeFakeIndexedDb({
    "easyoffice.user-templates.v1": { templates: { keyPath: "id", rows: baseRows } },
  });
  const truncRes = await mig.migrateIndexedDb(
    truncIdb,
    mig.LEGACY_IDB_NAMES.userTemplates,
    "consorsoffice.user-templates.v1",
    [{ name: "templates", keyPath: "id" }],
    { maxRecords: 1 },
  );
  assert.equal(truncRes.migrated, 1);
  assert.equal(truncRes.deletedLegacy, false);
  assert.equal(truncIdb.hasDb("easyoffice.user-templates.v1"), true);
});
