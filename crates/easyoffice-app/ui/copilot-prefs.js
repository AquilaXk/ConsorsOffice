// EasyOffice 코파일럿 창 간 공유 상태 동기화(데스크톱 셸 RAM/파일) 및 브라우저 비비밀 설정 폴백 저장소 (PD-253, PD-495).

(function (host) {
  "use strict";

  const FALLBACK_PREFS_KEY = "easyoffice.copilot.prefs.v1";
  const MAX_PREFS_STORAGE_BYTES = 64 * 1024;
  const MAX_PROVIDERS = 16;
  const MAX_PROVIDER_ID_BYTES = 64;
  const MAX_EFFORT_BYTES = 32;
  const MAX_URL_BYTES = 2048;
  const MAX_MODEL_BYTES = 256;
  const MAX_KEY_BYTES = 4096;
  const MAX_DISCOVERED_MODELS = 200;

  const utf8Len = (text) => host.__EASYOFFICE_COPILOT_TEXT__.utf8ByteLength(text);

  function hasControlChars(str) {
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      if ((code >= 0 && code <= 31) || code === 127) return true;
    }
    return false;
  }

  function cleanBoundedStr(val, maxBytes) {
    if (typeof val !== "string") return "";
    if (hasControlChars(val)) return "";
    const trimmed = val.trim();
    if (!trimmed || utf8Len(trimmed) > maxBytes) return "";
    return trimmed;
  }

  function cleanProviderId(val) {
    const s = cleanBoundedStr(val, MAX_PROVIDER_ID_BYTES);
    return /^[a-z0-9_-]+$/.test(s) ? s : "";
  }

  function cleanEffort(val, fallback) {
    const s = cleanBoundedStr(val, MAX_EFFORT_BYTES);
    if (!s || !/^[a-z0-9_-]+$/.test(s)) return fallback;
    return s;
  }

  function cleanEndpointUrl(val) {
    const s = cleanBoundedStr(val, MAX_URL_BYTES);
    if (!s || (!s.startsWith("http://") && !s.startsWith("https://"))) return "";
    return s;
  }

  function collectProviderEntries(entries, valCleaner, out = Object.create(null)) {
    let count = 0;
    for (const [k, v] of entries) {
      if (count >= MAX_PROVIDERS) break;
      const pk = cleanProviderId(k);
      const pv = valCleaner(v);
      if (pk && pv) {
        out[pk] = pv;
        count += 1;
      }
    }
    return out;
  }

  function sanitizeMap(raw, valCleaner) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Object.create(null);
    return collectProviderEntries(Object.entries(raw), valCleaner);
  }

  function sanitizeDiscovered(raw) {
    const out = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    let pCount = 0;
    for (const [k, list] of Object.entries(raw)) {
      if (pCount >= MAX_PROVIDERS) break;
      const pk = cleanProviderId(k);
      if (!pk || !Array.isArray(list)) continue;
      const cleanList = [];
      for (const item of list) {
        if (cleanList.length >= MAX_DISCOVERED_MODELS) break;
        if (!item || typeof item !== "object") continue;
        const id = cleanBoundedStr(item.id, MAX_MODEL_BYTES);
        if (!id) continue;
        const name = cleanBoundedStr(item.name, MAX_MODEL_BYTES) || id;
        const cw = Number(item.contextWindow);
        cleanList.push({
          id,
          name,
          ...(Number.isFinite(cw) && cw > 0 ? { contextWindow: Math.round(cw) } : {}),
          supportsReasoning: Boolean(item.supportsReasoning),
        });
      }
      if (cleanList.length > 0) {
        out[pk] = cleanList;
        pCount += 1;
      }
    }
    return out;
  }

  function mapToPlainObject(map, valCleaner) {
    if (!(map instanceof Map)) return {};
    return collectProviderEntries(map.entries(), valCleaner, {});
  }

  function replaceMapFromObject(targetMap, obj) {
    targetMap.clear();
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      targetMap.set(k, v);
    }
  }

  function createCopilotPrefsStore({ catalog, getBridge, getStorage } = {}) {
    let mutationSeq = 0;
    let syncQueue = Promise.resolve();

    const desktopBridge = () => (typeof getBridge === "function" ? getBridge() : host.__EASYOFFICE_DESKTOP_BRIDGE__);
    const webStorage = () => {
      try {
        return typeof getStorage === "function" ? getStorage() : host.localStorage || null;
      } catch {
        return null;
      }
    };
    const isDesktopMode = () => {
      const b = desktopBridge();
      return Boolean(b?.isAvailable?.() && typeof b?.copilotShared?.get === "function" && typeof b?.copilotShared?.set === "function");
    };

    function sanitizePrefsPayload(raw) {
      const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      return {
        activeProvider: cleanProviderId(src.activeProvider),
        activeModel: cleanBoundedStr(src.activeModel, MAX_MODEL_BYTES),
        reasoningEffort: cleanEffort(src.reasoningEffort, catalog?.DEFAULT_REASONING_EFFORT || "medium"),
        urlsByProvider: sanitizeMap(src.urlsByProvider, cleanEndpointUrl),
        modelsByProvider: sanitizeMap(src.modelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
        fastModelsByProvider: sanitizeMap(src.fastModelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
      };
    }

    function readFallbackLocalPrefs() {
      const storage = webStorage();
      if (!storage || typeof storage.getItem !== "function") return null;
      try {
        const raw = storage.getItem(FALLBACK_PREFS_KEY);
        if (typeof raw !== "string" || !raw || utf8Len(raw) > MAX_PREFS_STORAGE_BYTES) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        if (
          Object.hasOwn(parsed, "apiKey") ||
          Object.hasOwn(parsed, "keysByProvider") ||
          Object.hasOwn(parsed, "keyUrlsByProvider") ||
          Object.hasOwn(parsed, "discoveredByProvider")
        ) {
          // Discard corrupted or tampered records carrying forbidden secret keys.
          return null;
        }
        return sanitizePrefsPayload(parsed);
      } catch {
        return null;
      }
    }

    function writeFallbackLocalPrefs(prefsPayload) {
      const storage = webStorage();
      if (!storage || typeof storage.setItem !== "function") return false;
      try {
        const clean = sanitizePrefsPayload(prefsPayload);
        const encoded = JSON.stringify(clean);
        if (utf8Len(encoded) > MAX_PREFS_STORAGE_BYTES) return false;
        storage.setItem(FALLBACK_PREFS_KEY, encoded);
        return true;
      } catch {
        return false;
      }
    }

    function sync(applySnapshot) {
      const task = syncQueue.then(async () => {
        const readAtSeq = mutationSeq;
        if (isDesktopMode()) {
          let raw;
          try {
            raw = await desktopBridge().copilotShared.get();
          } catch {
            return false;
          }
          if (readAtSeq !== mutationSeq || !raw || typeof raw !== "object") return false;
          const prefs = sanitizePrefsPayload(raw);
          const keysByProvider = sanitizeMap(raw.keysByProvider, (v) => cleanBoundedStr(v, MAX_KEY_BYTES));
          const keyUrlsByProvider = sanitizeMap(raw.keyUrlsByProvider, cleanEndpointUrl);
          for (const k of Object.keys(keyUrlsByProvider)) {
            if (!Object.hasOwn(keysByProvider, k)) delete keyUrlsByProvider[k];
          }
          const discoveredByProvider = sanitizeDiscovered(raw.discoveredByProvider);
          applySnapshot?.({
            ...prefs,
            keysByProvider,
            keyUrlsByProvider,
            discoveredByProvider,
            includeSecrets: true,
          });
          return true;
        }
        const localPrefs = readFallbackLocalPrefs();
        if (!localPrefs || readAtSeq !== mutationSeq) return false;
        applySnapshot?.({
          ...localPrefs,
          includeSecrets: false,
        });
        return true;
      });
      syncQueue = task.catch(() => false);
      return task;
    }

    function save(state) {
      mutationSeq += 1;
      const prefsPayload = sanitizePrefsPayload({
        activeProvider: state?.providerKind || "",
        activeModel: state?.providerModel || "",
        reasoningEffort: state?.reasoningEffort || catalog?.DEFAULT_REASONING_EFFORT || "medium",
        urlsByProvider: mapToPlainObject(state?.urlsByProvider, cleanEndpointUrl),
        modelsByProvider: mapToPlainObject(state?.modelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
        fastModelsByProvider: mapToPlainObject(state?.fastModelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
      });

      if (isDesktopMode()) {
        const keysByProvider = mapToPlainObject(state?.keysByProvider, (v) => cleanBoundedStr(v, MAX_KEY_BYTES));
        const keyUrlsByProvider = mapToPlainObject(state?.keyUrlsByProvider, cleanEndpointUrl);
        for (const k of Object.keys(keyUrlsByProvider)) {
          if (!Object.hasOwn(keysByProvider, k)) delete keyUrlsByProvider[k];
        }
        const discoveredObj = Object.create(null);
        if (state?.discoveredByProvider instanceof Map) {
          let pCount = 0;
          for (const [k, v] of state.discoveredByProvider.entries()) {
            if (pCount >= MAX_PROVIDERS) break;
            const pk = cleanProviderId(k);
            if (!pk) continue;
            discoveredObj[pk] = v;
            pCount += 1;
          }
        }
        const payload = {
          ...prefsPayload,
          keysByProvider,
          keyUrlsByProvider,
          discoveredByProvider: sanitizeDiscovered(discoveredObj),
        };
        const p = Promise.resolve(desktopBridge().copilotShared.set(payload)).catch(() => null);
        syncQueue = syncQueue.then(() => p);
        return p;
      }

      // Browser / --serve fallback stores ONLY non-secret preferences, never API keys or tokens.
      writeFallbackLocalPrefs(prefsPayload);
      return Promise.resolve(null);
    }

    return {
      FALLBACK_PREFS_KEY,
      sync,
      save,
      isDesktopMode,
      replaceMapFromObject,
    };
  }

  host.__EASYOFFICE_COPILOT_PREFS__ = {
    FALLBACK_PREFS_KEY,
    MAX_PREFS_STORAGE_BYTES,
    createCopilotPrefsStore,
    replaceMapFromObject,
  };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
