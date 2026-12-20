import assert from "node:assert/strict";

const trackErrors = (page) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e?.message || String(e)));
  return errors;
};

export const storageMigrationPd533Steps = [
  ["PD-535: 실제 WebKit localStorage·sessionStorage·IndexedDB 구 키 마이그레이션", async (page) => {
    const errors = trackErrors(page);
    try {
      await page.evaluate(async () => {
        const now = Date.now();
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem("easyoffice.theme-mode", "dark");
        localStorage.setItem(
          "easyoffice.doc-default-theme",
          JSON.stringify({
            id: "easyoffice",
            name: "EasyOffice",
            colorId: "easyoffice",
            colors: ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"],
            majorFont: "맑은 고딕",
            minorFont: "맑은 고딕",
            styleSet: "modern",
            paraSpacing: "open",
            effect: "office",
          }),
        );
        const rec = {
          version: 1,
          savedAt: now,
          dirty: true,
          baseline: "0-0",
          titles: { DOC: "구버전 복구 문서.docx" },
          snapshot: {
            activeModule: "DOC",
            docTabs: { DOC: { editorNodes: [{ t: "el", tag: "p", attrs: {}, data: {}, style: {}, children: [{ t: "text", v: "이전 본문" }] }], layoutStyle: {} } },
            sheets: {},
            sheetRowCounts: {},
            slides: [],
          },
        };
        localStorage.setItem("easyoffice.workspace.autosave.v1.wk-leg-1", JSON.stringify(rec));
        localStorage.setItem(
          "easyoffice.workspace.recovery.index.v1",
          JSON.stringify([{ id: "wk-leg-1", module: "DOC", title: "구버전 복구 문서.docx", savedAt: now }]),
        );
        sessionStorage.setItem("easyoffice.hwp.tabId", "wk-legacy-tab-99");

        const deleteDb = (name) => new Promise((resolve) => {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        });
        await Promise.all([
          deleteDb("easyoffice.hwp.autosave.v1"),
          deleteDb("consorsoffice.hwp.autosave.v1"),
          deleteDb("easyoffice.user-templates.v1"),
          deleteDb("consorsoffice.user-templates.v1"),
        ]);

        const seedDb = (name, stores) => new Promise((resolve, reject) => {
          const req = indexedDB.open(name, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            for (const s of stores) {
              if (!db.objectStoreNames.contains(s.name)) {
                db.createObjectStore(s.name, { keyPath: s.keyPath });
              }
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(stores.map((s) => s.name), "readwrite");
            for (const s of stores) {
              const store = tx.objectStore(s.name);
              for (const row of s.rows) store.put(row);
            }
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(new Error(`seed failed: ${name}`)); };
          };
          req.onerror = () => reject(new Error(`open failed: ${name}`));
        });

        await seedDb("easyoffice.hwp.autosave.v1", [
          {
            name: "records",
            keyPath: "tabId",
            rows: [
              { tabId: "tab-shared", fileName: "old.hwp", format: "hwp", savedAt: 100, size: 2, bytes: new Uint8Array([1, 2]) },
              { tabId: "tab-legacy", fileName: "legacy.hwpx", format: "hwpx", savedAt: 200, size: 3, bytes: new Uint8Array([3, 4, 5]) },
            ],
          },
          {
            name: "meta",
            keyPath: "tabId",
            rows: [
              { tabId: "tab-shared", fileName: "old.hwp", savedAt: 100, size: 2 },
              { tabId: "tab-legacy", fileName: "legacy.hwpx", savedAt: 200, size: 3 },
            ],
          },
        ]);
        await seedDb("consorsoffice.hwp.autosave.v1", [
          {
            name: "records",
            keyPath: "tabId",
            rows: [{ tabId: "tab-shared", fileName: "new.hwp", format: "hwp", savedAt: 999, size: 1, bytes: new Uint8Array([9]) }],
          },
          {
            name: "meta",
            keyPath: "tabId",
            rows: [{ tabId: "tab-shared", fileName: "new.hwp", savedAt: 999, size: 1 }],
          },
        ]);
        await seedDb("easyoffice.user-templates.v1", [
          {
            name: "templates",
            keyPath: "id",
            rows: [{ id: "0123456789abcdef", name: "웹킷 템플릿", format: "template", bytes: 8, updatedAt: 500, base64: "QUFBQQ==" }],
          },
        ]);
      });

      await page.reload();
      await page.waitForSelector('#home-screen .home-recovery:not([hidden]) [data-recovery-restore="wk-leg-1"]');

      const bootCheck = await page.evaluate(() => ({
        themeMode: document.documentElement.dataset.themeMode,
        themeEffective: document.documentElement.dataset.themeEffective,
        legacyTheme: localStorage.getItem("easyoffice.theme-mode"),
        currentTheme: localStorage.getItem("consorsoffice.theme-mode"),
        docTheme: JSON.parse(localStorage.getItem("consorsoffice.doc-default-theme") || "null"),
        legacyTabId: sessionStorage.getItem("easyoffice.hwp.tabId"),
        currentTabId: sessionStorage.getItem("consorsoffice.hwp.tabId"),
        legacyAutosave: localStorage.getItem("easyoffice.workspace.autosave.v1.wk-leg-1"),
        currentAutosave: Boolean(localStorage.getItem("consorsoffice.workspace.autosave.v1.wk-leg-1")),
      }));
      assert.equal(bootCheck.themeMode, "dark");
      assert.equal(bootCheck.themeEffective, "dark");
      assert.equal(bootCheck.legacyTheme, null);
      assert.equal(bootCheck.currentTheme, "dark");
      assert.equal(bootCheck.docTheme?.id, "consorsoffice");
      assert.equal(bootCheck.docTheme?.colorId, "consorsoffice");
      assert.equal(bootCheck.docTheme?.name, "ConsorsOffice");
      assert.equal(bootCheck.legacyTabId, null);
      assert.equal(bootCheck.currentTabId, "wk-legacy-tab-99");
      assert.equal(bootCheck.legacyAutosave, null);
      assert.equal(bootCheck.currentAutosave, true);

      const idbCheck = await page.evaluate(async () => {
        const mig = window.__CONSORSOFFICE_STORAGE_MIGRATION__;
        const hwpRes = await mig.migrateIndexedDb(
          indexedDB,
          mig.LEGACY_IDB_NAMES.hwpAutosave,
          "consorsoffice.hwp.autosave.v1",
          [
            { name: "records", keyPath: "tabId" },
            { name: "meta", keyPath: "tabId" },
          ],
        );
        const tplRes = await mig.migrateIndexedDb(
          indexedDB,
          mig.LEGACY_IDB_NAMES.userTemplates,
          "consorsoffice.user-templates.v1",
          [{ name: "templates", keyPath: "id" }],
        );
        const dbs = typeof indexedDB.databases === "function"
          ? (await indexedDB.databases()).map((d) => d.name)
          : [];

        const readAll = (dbName, storeName) => new Promise((resolve, reject) => {
          const req = indexedDB.open(dbName, 1);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction([storeName], "readonly");
            const getReq = tx.objectStore(storeName).getAll();
            let rows = [];
            getReq.onsuccess = () => { rows = getReq.result || []; };
            tx.oncomplete = () => { db.close(); resolve(rows); };
            tx.onerror = () => { db.close(); reject(new Error(`read failed: ${dbName}`)); };
          };
          req.onerror = () => reject(new Error(`open failed: ${dbName}`));
        });

        const hwpRecords = await readAll("consorsoffice.hwp.autosave.v1", "records");
        const templates = await readAll("consorsoffice.user-templates.v1", "templates");
        return { hwpRes, tplRes, dbs, hwpRecords, templates };
      });

      assert.equal(idbCheck.hwpRes.migrated, 2);
      assert.equal(idbCheck.hwpRes.keptCurrent, 2);
      assert.equal(idbCheck.hwpRes.deletedLegacy, true);
      assert.equal(idbCheck.tplRes.migrated, 1);
      assert.equal(idbCheck.tplRes.deletedLegacy, true);
      assert.equal(idbCheck.dbs.includes("easyoffice.hwp.autosave.v1"), false);
      assert.equal(idbCheck.dbs.includes("easyoffice.user-templates.v1"), false);
      assert.equal(idbCheck.hwpRecords.find((r) => r.tabId === "tab-shared")?.fileName, "new.hwp");
      assert.equal(idbCheck.hwpRecords.find((r) => r.tabId === "tab-legacy")?.fileName, "legacy.hwpx");
      assert.equal(idbCheck.templates.length, 1);
      assert.equal(idbCheck.templates[0].name, "웹킷 템플릿");
      assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
    } finally {
      await page.evaluate(async () => {
        localStorage.clear();
        sessionStorage.clear();
        window.__CONSORSOFFICE_THEME__?.setMode?.("light");
        const deleteDb = (name) => new Promise((resolve) => {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        });
        await Promise.all([
          deleteDb("easyoffice.hwp.autosave.v1"),
          deleteDb("consorsoffice.hwp.autosave.v1"),
          deleteDb("easyoffice.user-templates.v1"),
          deleteDb("consorsoffice.user-templates.v1"),
        ]);
      }).catch(() => {});
    }
  }],
];
