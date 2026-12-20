(function (host) {
  "use strict";

  // 파일 > 템플릿으로 별도 저장 of the Pages window (PD-453 · PD-459 · PD-477):
  // - `저장`: writes the official `.template` package (same ZIP/IWA format as `.pages`, verified before delivery,
  //   never overwrites in place).
  // - `템플릿 선택 화면에 추가`: stores the `.template` package in the app data folder via the desktop shell's
  //   `userTemplates` commands (`save_user_template`, `list_user_templates`, `read_user_template`, `delete_user_template`),
  //   with a full-binary IndexedDB store when running outside the desktop shell (`--serve` / browser preview).
  //   Both paths enforce the same ceilings (64 templates, 10 MiB each, 100 MiB total, 1..64-char safe names).
  // Reuse (구현 원칙 3단계): (1) no external library; (2) reuses `export-dialog.js` (`exportAsFormat` / `encodeDocumentAsTemplate`),
  // engine `pack_pages` (`.template`), `desktop-bridge.js` `userTemplates`, and `sheet-dialog-kit.js`; (3) adds the store
  // adapter and button wiring only.

  const MAX_NAME_CHARS = 64;
  const MAX_TEMPLATES = 64;
  const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
  const DB_NAME = "consorsoffice.user-templates.v1";
  const STORE_NAME = "templates";
  const ALLOWED_FORMATS = new Set(["template", "dotx"]);
  const INVALID_NAME_CHAR_RE = /[<>:"/\\|?*]/;
  const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
  const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
  const VALID_ID_RE = /^[0-9a-f]{16}$/;

  const feedback = (document, text) => {
    const el = document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  function checkFileName(raw) {
    const name = String(raw ?? "").trim();
    const len = Array.from(name).length;
    if (len === 0 || len > MAX_NAME_CHARS) {
      return { error: "템플릿 이름은 1자 이상 " + MAX_NAME_CHARS + "자 이하로 입력하세요" };
    }
    return { name };
  }

  function checkName(raw) {
    const text = String(raw ?? "");
    if (CONTROL_CHAR_RE.test(text)) {
      return { error: "템플릿 이름에 허용되지 않는 제어 문자가 있습니다" };
    }
    const base = checkFileName(text);
    if (base.error) return base;
    const name = base.name;
    if (
      name === "." ||
      name === ".." ||
      name.endsWith(".") ||
      name.includes("..") ||
      INVALID_NAME_CHAR_RE.test(name) ||
      WINDOWS_RESERVED_RE.test(name.split(".")[0] || "")
    ) {
      return { error: "사용할 수 없는 템플릿 이름입니다" };
    }
    return { name };
  }

  function makeLocalId(format, name) {
    let hi = 0x811c9dc5;
    let lo = 0xcbf29ce4;
    const input = format + "\0" + name.toLowerCase();
    for (let i = 0; i < input.length; i += 1) {
      const c = input.charCodeAt(i);
      hi = Math.imul(hi ^ (c & 0xff), 0x01000193) >>> 0;
      lo = Math.imul(lo ^ ((c >>> 8) & 0xff) ^ (i & 0xff), 0x01000193) >>> 0;
    }
    return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
  }

  function approxBase64Bytes(b64) {
    const s = String(b64 || "").trim();
    if (!s) return 0;
    const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((s.length * 3) / 4) - pad);
  }

  // Fallback binary store for `--serve` / browser tests when Tauri desktop shell is absent.
  const memoryFallback = new Map();
  let idbPromise = null;

  function openIdb() {
    if (idbPromise) return idbPromise;
    const idb = host.indexedDB;
    if (!idb || typeof idb.open !== "function") return Promise.resolve(null);
    idbPromise = (async () => {
      const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
      if (mig?.migrateIndexedDb && mig.LEGACY_IDB_NAMES?.userTemplates) {
        await mig.migrateIndexedDb(idb, mig.LEGACY_IDB_NAMES.userTemplates, DB_NAME, [
          { name: STORE_NAME, keyPath: "id" },
        ]).catch(() => null);
      }
      return new Promise((resolve) => {
        try {
          const req = idb.open(DB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              db.createObjectStore(STORE_NAME, { keyPath: "id" });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    })();
    return idbPromise;
  }

  async function idbRun(mode, fn) {
    const db = await openIdb();
    if (!db) return { ok: false, value: null };
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction([STORE_NAME], mode);
        let box = null;
        tx.oncomplete = () => resolve({ ok: true, value: box });
        tx.onerror = () => reject(new Error("로컬 템플릿 저장소 작업에 실패했습니다"));
        tx.onabort = () => reject(new Error("로컬 템플릿 저장소 작업이 중단되었습니다"));
        box = fn(tx.objectStore(STORE_NAME));
      } catch (err) {
        reject(err);
      }
    });
  }

  async function fallbackListAll() {
    const res = await idbRun("readonly", (store) => {
      const box = { rows: [] };
      const req = store.getAll();
      req.onsuccess = () => { box.rows = Array.isArray(req.result) ? req.result : []; };
      return box;
    });
    const rows = res.ok ? res.value.rows : Array.from(memoryFallback.values());
    return rows.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  }

  function hasShellTemplates() {
    const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    return Boolean(bridge?.isAvailable?.() && bridge?.userTemplates?.save);
  }

  const userTemplateStore = Object.freeze({
    async save(rawName, rawFormat, base64) {
      const checked = checkName(rawName);
      if (checked.error) throw new Error(checked.error);
      const format = String(rawFormat || "").trim().toLowerCase();
      if (!ALLOWED_FORMATS.has(format)) throw new Error("지원하지 않는 템플릿 형식입니다");
      const trimmedB64 = String(base64 || "").trim();
      const bytes = approxBase64Bytes(trimmedB64);
      if (bytes <= 0) throw new Error("빈 템플릿은 저장할 수 없습니다");
      if (bytes > MAX_TEMPLATE_BYTES) throw new Error("템플릿 크기가 10 MiB 한도를 초과했습니다");
      if (hasShellTemplates()) {
        return host.__CONSORSOFFICE_DESKTOP_BRIDGE__.userTemplates.save(checked.name, format, trimmedB64);
      }
      const existing = await fallbackListAll();
      const id = makeLocalId(format, checked.name);
      const hasSame = existing.some((e) => e.id === id);
      if (!hasSame && existing.length >= MAX_TEMPLATES) {
        throw new Error("나의 템플릿은 최대 " + MAX_TEMPLATES + "개까지 보관할 수 있습니다");
      }
      const otherBytes = existing.filter((e) => e.id !== id).reduce((acc, e) => acc + Number(e.bytes || 0), 0);
      if (otherBytes + bytes > MAX_TOTAL_BYTES) {
        throw new Error("나의 템플릿 전체 용량 한도(100 MiB)를 초과했습니다");
      }
      const record = { id, name: checked.name, format, bytes, updatedAt: Date.now(), base64: trimmedB64 };
      const stored = await idbRun("readwrite", (store) => store.put(record));
      if (!stored.ok) memoryFallback.set(id, record);
      return { id, name: record.name, format, bytes, updatedAt: record.updatedAt };
    },

    async list() {
      if (hasShellTemplates()) {
        const items = await host.__CONSORSOFFICE_DESKTOP_BRIDGE__.userTemplates.list();
        return Array.isArray(items) ? items : [];
      }
      const rows = await fallbackListAll();
      return rows.map(({ id, name, format, bytes, updatedAt }) => ({ id, name, format, bytes, updatedAt }));
    },

    async read(rawId) {
      const id = String(rawId || "").trim();
      if (!VALID_ID_RE.test(id)) throw new Error("템플릿 식별자가 올바르지 않습니다");
      if (hasShellTemplates()) {
        return host.__CONSORSOFFICE_DESKTOP_BRIDGE__.userTemplates.read(id);
      }
      const rows = await fallbackListAll();
      const found = rows.find((r) => r.id === id);
      if (!found) throw new Error("요청한 템플릿을 찾을 수 없습니다");
      return {
        id: found.id,
        name: found.name,
        format: found.format,
        fileName: found.name + "." + found.format,
        base64: found.base64,
      };
    },

    async remove(rawId) {
      const id = String(rawId || "").trim();
      if (!VALID_ID_RE.test(id)) throw new Error("템플릿 식별자가 올바르지 않습니다");
      if (hasShellTemplates()) {
        return host.__CONSORSOFFICE_DESKTOP_BRIDGE__.userTemplates.remove(id);
      }
      const res = await idbRun("readwrite", (store) => store.delete(id));
      if (!res.ok) return memoryFallback.delete(id);
      return true;
    },
  });

  function bind(document) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const status = (text) => {
      const el = document.getElementById("pages-template-status");
      if (el) el.textContent = text;
    };

    document.getElementById("btn-pages-template-file")?.addEventListener("click", async () => {
      const checked = checkFileName(document.getElementById("pages-template-name")?.value);
      if (checked.error) return status(checked.error);
      const exportAs = host.__CONSORSOFFICE_EXPORT_AS__;
      if (typeof exportAs !== "function") return status("템플릿으로 저장할 수 없습니다");
      kit.closeDialog("pages-template-dialog");
      await exportAs("template", checked.name);
    });

    document.getElementById("btn-pages-template-add")?.addEventListener("click", async () => {
      const checked = checkName(document.getElementById("pages-template-name")?.value);
      if (checked.error) return status(checked.error);
      const encodeTpl = host.__CONSORSOFFICE_ENCODE_TEMPLATE__;
      if (typeof encodeTpl !== "function") return status("템플릿을 생성할 수 없습니다");
      const addBtn = document.getElementById("btn-pages-template-add");
      if (addBtn) addBtn.disabled = true;
      try {
        const encoded = await encodeTpl("template", checked.name);
        if (!encoded?.ok) {
          status(encoded?.error || "템플릿을 생성할 수 없습니다");
          return;
        }
        const saved = await userTemplateStore.save(checked.name, "template", encoded.base64);
        kit.closeDialog("pages-template-dialog");
        feedback(document, "나의 템플릿에 추가됨: " + saved.name);
      } catch (err) {
        status(err?.message || "템플릿 선택 화면에 추가하지 못했습니다");
      } finally {
        if (addBtn) addBtn.disabled = false;
      }
    });

    document.getElementById("pages-template-dialog")?.querySelectorAll("[data-dialog-close]")?.forEach((b) =>
      b.addEventListener("click", () => kit.closeDialog("pages-template-dialog"))
    );
    return kit;
  }

  let kit = null;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("pages-template-save", (env) => {
    const document = env.document;
    // The document window has its own save as a template (`파일 ▸ 서식 파일로 저장`); this one is the Pages window's.
    if (env.editor?.dataset?.eoDocFlavor !== "pages") return feedback(document, "템플릿으로 별도 저장은 이 창에서 쓸 수 없습니다");
    kit ??= bind(document);
    const name = document.getElementById("pages-template-name");
    if (name) name.value = "";
    const el = document.getElementById("pages-template-status");
    if (el) el.textContent = "";
    kit.openDialog("pages-template-dialog");
    name?.focus?.();
    feedback(document, "템플릿으로 별도 저장: 이름을 입력하세요");
  });

  host.__CONSORSOFFICE_USER_TEMPLATE_STORE__ = userTemplateStore;
  host.__CONSORSOFFICE_PAGES_TEMPLATES__ = { checkName, MAX_NAME_CHARS, MAX_TEMPLATES, MAX_TEMPLATE_BYTES, MAX_TOTAL_BYTES };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
