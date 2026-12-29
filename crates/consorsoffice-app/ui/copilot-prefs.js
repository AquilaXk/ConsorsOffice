// ConsorsOffice 코파일럿 창 간 공유 상태 동기화(데스크톱 셸 RAM/파일) 및 브라우저 비비밀 설정 폴백 저장소 (PD-253, PD-495).

(function (host) {
  "use strict";

  const FALLBACK_PREFS_KEY = "consorsoffice.copilot.prefs.v1";
  const DEFAULT_INSTANT_APPLY = true;
  const DEFAULT_HIDE_AI_CURSOR = false;
  const MAX_PREFS_STORAGE_BYTES = 64 * 1024;
  const MAX_PROVIDERS = 16;
  const MAX_PROVIDER_ID_BYTES = 64;
  const MAX_EFFORT_BYTES = 32;
  const MAX_URL_BYTES = 2048;
  const MAX_MODEL_BYTES = 256;
  const MAX_KEY_BYTES = 4096;
  const MAX_DISCOVERED_MODELS = 200;

  const utf8Len = (text) => host.__CONSORSOFFICE_COPILOT_TEXT__.utf8ByteLength(text);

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

  function cleanEnterpriseHost(val) {
    const s = cleanBoundedStr(val, 255).toLowerCase();
    if (!s || s.startsWith(".") || s.endsWith(".") || /[\/\\@?#\s]/.test(s)) return "";
    return /^[a-z0-9:.-]+$/.test(s) ? s : "";
  }

  const ENDPOINT_QUERY_RE = /^api-version=[A-Za-z0-9._-]{1,64}$/;

  function cleanEnterpriseUrl(val, provider) {
    const s = cleanBoundedStr(val, MAX_URL_BYTES);
    if (!s || /[\\@#%\s]/.test(s)) return "";
    const qIdx = s.indexOf("?");
    const base = qIdx >= 0 ? s.slice(0, qIdx) : s;
    if (qIdx >= 0) {
      const query = s.slice(qIdx + 1);
      if (!ENDPOINT_QUERY_RE.test(query)) return "";
    }
    if (provider === "ollama" || provider === "lmstudio" || provider === "local_http") {
      return /^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d{1,5}(?:\/|$)/i.test(base) ? s : "";
    }
    return base.startsWith("https://") ? s : "";
  }

  const VALID_PII_MODES = new Set(["optional", "mandatory", "block_egress"]);
  const VALID_NETWORK_MODES = new Set(["cloud", "lan_only", "loopback_only"]);

  function cleanEnterprisePolicy(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const managed = raw.managed === true;
    const lockProvider = raw.lockProvider === true;
    const provider = cleanProviderId(raw.provider);
    const baseUrl = provider ? cleanEnterpriseUrl(raw.baseUrl, provider) : "";
    const model = cleanBoundedStr(raw.model, MAX_MODEL_BYTES);
    const source = cleanBoundedStr(raw.source, 32) || "none";
    const allowedHosts = Array.isArray(raw.allowedHosts)
      ? raw.allowedHosts.slice(0, 64).map(cleanEnterpriseHost).filter(Boolean)
      : [];
    const rawPiiMode = cleanBoundedStr(raw.piiMode, 32).toLowerCase();
    const piiMode = VALID_PII_MODES.has(rawPiiMode) ? rawPiiMode : "optional";
    const requireZdr = raw.requireZdr === true;
    const zdrAttestedHosts = Array.isArray(raw.zdrAttestedHosts)
      ? raw.zdrAttestedHosts.slice(0, 64).map(cleanEnterpriseHost).filter(Boolean)
      : [];
    const rawNetworkMode = cleanBoundedStr(raw.networkMode, 32).toLowerCase();
    const networkMode = VALID_NETWORK_MODES.has(rawNetworkMode) ? rawNetworkMode : "cloud";
    const auditLogEnabled = raw.auditLogEnabled === true;
    if (
      !managed
      && !lockProvider
      && !provider
      && !baseUrl
      && !model
      && allowedHosts.length === 0
      && piiMode === "optional"
      && !requireZdr
      && zdrAttestedHosts.length === 0
      && networkMode === "cloud"
      && !auditLogEnabled
      && !raw.proxyConfigured
      && !raw.proxyLockedByAdmin
      && !raw.caBundleConfigured
    ) {
      return null;
    }
    return {
      managed,
      ...(provider ? { provider } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(model ? { model } : {}),
      lockProvider,
      allowedHosts,
      piiMode,
      requireZdr,
      zdrAttestedHosts,
      networkMode,
      auditLogEnabled,
      proxyConfigured: raw.proxyConfigured === true,
      proxyLockedByAdmin: raw.proxyLockedByAdmin === true,
      caBundleConfigured: raw.caBundleConfigured === true,
      source,
    };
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

  function sanitizeMapPatch(raw, valCleaner) {
    const out = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    let count = 0;
    for (const [k, v] of Object.entries(raw)) {
      if (count >= MAX_PROVIDERS) break;
      const pk = cleanProviderId(k);
      if (!pk) continue;
      if (typeof v === "string" && v.trim() === "") {
        out[pk] = "";
        count += 1;
        continue;
      }
      const pv = valCleaner(v);
      if (pv) {
        out[pk] = pv;
        count += 1;
      }
    }
    return out;
  }

  function sanitizeKeyUpdates(raw) {
    const out = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    let count = 0;
    for (const [k, entry] of Object.entries(raw)) {
      if (count >= MAX_PROVIDERS) break;
      const pk = cleanProviderId(k);
      if (!pk || !entry || typeof entry !== "object") continue;
      const key = cleanBoundedStr(entry.apiKey, MAX_KEY_BYTES);
      if (key) {
        const url = cleanEndpointUrl(entry.baseUrl);
        out[pk] = url ? { apiKey: key, baseUrl: url } : { apiKey: key };
      } else {
        out[pk] = { apiKey: null };
      }
      count += 1;
    }
    return out;
  }

  function mergeMapPatch(dst, patch) {
    const out = Object.assign(Object.create(null), dst || {});
    if (!patch || typeof patch !== "object") return out;
    for (const [k, v] of Object.entries(patch)) {
      if (v) out[k] = v;
      else delete out[k];
    }
    return sanitizeMap(out, (x) => x);
  }

  function isFullDesktopSnapshot(raw) {
    return Boolean(
      raw &&
      typeof raw === "object" &&
      Object.hasOwn(raw, "activeProvider") &&
      Object.hasOwn(raw, "urlsByProvider") &&
      Object.hasOwn(raw, "keysByProvider") &&
      Object.hasOwn(raw, "discoveredByProvider")
    );
  }

  function createCopilotPrefsStore({ catalog, getBridge, getStorage } = {}) {
    let mutationSeq = 0;
    let pendingWrites = 0;
    let lastVersion = 0;
    let syncQueue = Promise.resolve();
    let instantApply = DEFAULT_INSTANT_APPLY;
    let hideAiCursor = DEFAULT_HIDE_AI_CURSOR;

    const desktopBridge = () => (typeof getBridge === "function" ? getBridge() : host.__CONSORSOFFICE_DESKTOP_BRIDGE__);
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
      const out = {
        activeProvider: cleanProviderId(src.activeProvider),
        activeModel: cleanBoundedStr(src.activeModel, MAX_MODEL_BYTES),
        reasoningEffort: cleanEffort(src.reasoningEffort, catalog?.DEFAULT_REASONING_EFFORT || "medium"),
        urlsByProvider: sanitizeMap(src.urlsByProvider, cleanEndpointUrl),
        modelsByProvider: sanitizeMap(src.modelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
        fastModelsByProvider: sanitizeMap(src.fastModelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES)),
      };
      if (typeof src.instantApply === "boolean") {
        out.instantApply = src.instantApply;
      }
      if (typeof src.hideAiCursor === "boolean") {
        out.hideAiCursor = src.hideAiCursor;
      }
      if (typeof src.allowLanLocal === "boolean") {
        out.allowLanLocal = src.allowLanLocal;
      }
      if (typeof src.useSystemProxy === "boolean") {
        out.useSystemProxy = src.useSystemProxy;
      }
      return out;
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

    function normalizeDesktopSnapshot(raw) {
      const prefs = sanitizePrefsPayload(raw);
      const keysByProvider = sanitizeMap(raw.keysByProvider, (v) => cleanBoundedStr(v, MAX_KEY_BYTES));
      const keyUrlsByProvider = sanitizeMap(raw.keyUrlsByProvider, cleanEndpointUrl);
      for (const k of Object.keys(keyUrlsByProvider)) {
        if (!Object.hasOwn(keysByProvider, k)) delete keyUrlsByProvider[k];
      }
      const discoveredByProvider = sanitizeDiscovered(raw.discoveredByProvider);
      const keychainNotice = cleanBoundedStr(raw.keychainNotice, 512);
      const enterprise = cleanEnterprisePolicy(raw.enterprise);
      return {
        ...prefs,
        allowLanLocal: raw.allowLanLocal === true,
        useSystemProxy: typeof raw.useSystemProxy === "boolean" ? raw.useSystemProxy : true,
        keysByProvider,
        keyUrlsByProvider,
        discoveredByProvider,
        keychainEnabled: Boolean(raw.keychainEnabled),
        keychainNotice,
        systemProxyDetected: Boolean(raw.systemProxyDetected),
        includeSecrets: true,
        ...(enterprise ? { enterprise } : {}),
      };
    }

    function sanitizePatchPayload(raw) {
      const src = raw && typeof raw === "object" ? raw : {};
      const out = Object.create(null);
      if (Object.hasOwn(src, "activeProvider") && src.activeProvider !== undefined) {
        out.activeProvider = cleanProviderId(src.activeProvider);
      }
      if (Object.hasOwn(src, "activeModel") && src.activeModel !== undefined) {
        out.activeModel = typeof src.activeModel === "string" && src.activeModel.trim() === ""
          ? ""
          : cleanBoundedStr(src.activeModel, MAX_MODEL_BYTES);
      }
      if (Object.hasOwn(src, "reasoningEffort") && src.reasoningEffort !== undefined) {
        out.reasoningEffort = cleanEffort(src.reasoningEffort, catalog?.DEFAULT_REASONING_EFFORT || "medium");
      }
      if (Object.hasOwn(src, "keychainEnabled") && typeof src.keychainEnabled === "boolean") {
        out.keychainEnabled = src.keychainEnabled;
      }
      if (Object.hasOwn(src, "allowLanLocal") && typeof src.allowLanLocal === "boolean") {
        out.allowLanLocal = src.allowLanLocal;
      }
      if (Object.hasOwn(src, "useSystemProxy") && typeof src.useSystemProxy === "boolean") {
        out.useSystemProxy = src.useSystemProxy;
      }
      if (Object.hasOwn(src, "instantApply") && typeof src.instantApply === "boolean") {
        out.instantApply = src.instantApply;
      }
      if (Object.hasOwn(src, "hideAiCursor") && typeof src.hideAiCursor === "boolean") {
        out.hideAiCursor = src.hideAiCursor;
      }
      if (src.urlsByProvider && typeof src.urlsByProvider === "object") {
        const urls = src.urlsByProvider instanceof Map
          ? mapToPlainObject(src.urlsByProvider, cleanEndpointUrl)
          : sanitizeMapPatch(src.urlsByProvider, cleanEndpointUrl);
        if (Object.keys(urls).length > 0) out.urlsByProvider = urls;
      }
      if (src.modelsByProvider && typeof src.modelsByProvider === "object") {
        const models = src.modelsByProvider instanceof Map
          ? mapToPlainObject(src.modelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES))
          : sanitizeMapPatch(src.modelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES));
        if (Object.keys(models).length > 0) out.modelsByProvider = models;
      }
      if (src.fastModelsByProvider && typeof src.fastModelsByProvider === "object") {
        const fast = src.fastModelsByProvider instanceof Map
          ? mapToPlainObject(src.fastModelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES))
          : sanitizeMapPatch(src.fastModelsByProvider, (v) => cleanBoundedStr(v, MAX_MODEL_BYTES));
        if (Object.keys(fast).length > 0) out.fastModelsByProvider = fast;
      }
      if (src.keyUpdates && typeof src.keyUpdates === "object") {
        const updates = sanitizeKeyUpdates(src.keyUpdates);
        if (Object.keys(updates).length > 0) out.keyUpdates = updates;
      }
      if (src.discoveredUpdates && typeof src.discoveredUpdates === "object") {
        const discovered = sanitizeDiscovered(src.discoveredUpdates);
        if (Object.keys(discovered).length > 0) out.discoveredUpdates = discovered;
      }
      return out;
    }

    function applyPatchToFallbackPrefs(current, patch) {
      const base = current || sanitizePrefsPayload({});
      const nextInstant = Object.hasOwn(patch, "instantApply") ? patch.instantApply : base.instantApply;
      const nextHideAiCursor = Object.hasOwn(patch, "hideAiCursor") ? patch.hideAiCursor : base.hideAiCursor;
      const nextAllowLan = Object.hasOwn(patch, "allowLanLocal") ? patch.allowLanLocal : base.allowLanLocal;
      const nextUseProxy = Object.hasOwn(patch, "useSystemProxy") ? patch.useSystemProxy : base.useSystemProxy;
      return sanitizePrefsPayload({
        activeProvider: Object.hasOwn(patch, "activeProvider") ? patch.activeProvider : base.activeProvider,
        activeModel: Object.hasOwn(patch, "activeModel") ? patch.activeModel : base.activeModel,
        reasoningEffort: Object.hasOwn(patch, "reasoningEffort") ? patch.reasoningEffort : base.reasoningEffort,
        urlsByProvider: patch.urlsByProvider ? mergeMapPatch(base.urlsByProvider, patch.urlsByProvider) : base.urlsByProvider,
        modelsByProvider: patch.modelsByProvider ? mergeMapPatch(base.modelsByProvider, patch.modelsByProvider) : base.modelsByProvider,
        fastModelsByProvider: patch.fastModelsByProvider ? mergeMapPatch(base.fastModelsByProvider, patch.fastModelsByProvider) : base.fastModelsByProvider,
        ...(typeof nextAllowLan === "boolean" ? { allowLanLocal: nextAllowLan } : {}),
        ...(typeof nextUseProxy === "boolean" ? { useSystemProxy: nextUseProxy } : {}),
        ...(typeof nextInstant === "boolean" ? { instantApply: nextInstant } : {}),
        ...(typeof nextHideAiCursor === "boolean" ? { hideAiCursor: nextHideAiCursor } : {}),
      });
    }

    const initialLocal = readFallbackLocalPrefs();
    if (initialLocal && typeof initialLocal.instantApply === "boolean") {
      instantApply = initialLocal.instantApply;
    }
    if (initialLocal && typeof initialLocal.hideAiCursor === "boolean") {
      hideAiCursor = initialLocal.hideAiCursor;
    }

    function getInstantApply() {
      return instantApply;
    }

    function setInstantApply(next) {
      instantApply = Boolean(next);
      return save({ instantApply });
    }

    function getHideAiCursor() {
      return hideAiCursor;
    }

    function setHideAiCursor(next) {
      hideAiCursor = Boolean(next);
      return save({ hideAiCursor });
    }

    function sync(applySnapshot) {
      const task = syncQueue.then(async () => {
        const readAtSeq = mutationSeq;
        if (pendingWrites > 0) return false;
        if (isDesktopMode()) {
          let raw;
          try {
            raw = await desktopBridge().copilotShared.get();
          } catch {
            return false;
          }
          if (readAtSeq !== mutationSeq || pendingWrites > 0 || !raw || typeof raw !== "object") return false;
          const ver = Number(raw.version) || 0;
          if (ver > 0 && ver < lastVersion) return false;
          if (ver > lastVersion) lastVersion = ver;
          const normalized = normalizeDesktopSnapshot(raw);
          instantApply = resolveInstantApply(normalized);
          hideAiCursor = resolveHideAiCursor(normalized);
          applySnapshot?.(normalized);
          return true;
        }
        const localPrefs = readFallbackLocalPrefs();
        if (!localPrefs || readAtSeq !== mutationSeq || pendingWrites > 0) return false;
        instantApply = resolveInstantApply(localPrefs);
        hideAiCursor = resolveHideAiCursor(localPrefs);
        applySnapshot?.({
          ...localPrefs,
          includeSecrets: false,
        });
        return true;
      });
      syncQueue = task.catch(() => false);
      return task;
    }

    function save(patchOrBuilder, { applyMerged } = {}) {
      mutationSeq += 1;
      pendingWrites += 1;
      const writeAtSeq = mutationSeq;
      const task = syncQueue.catch(() => false).then(async () => {
        let decremented = false;
        try {
          const rawPatch = typeof patchOrBuilder === "function" ? patchOrBuilder() : patchOrBuilder;
          const payload = sanitizePatchPayload(rawPatch);
          if (Object.keys(payload).length === 0) return null;

          if (isDesktopMode()) {
            const res = await desktopBridge().copilotShared.set(payload);
            pendingWrites = Math.max(0, pendingWrites - 1);
            decremented = true;
            const ver = Number(res?.version) || 0;
            if (ver > lastVersion) lastVersion = ver;
            if (writeAtSeq === mutationSeq && pendingWrites === 0 && isFullDesktopSnapshot(res)) {
              applyMerged?.(normalizeDesktopSnapshot(res));
            }
            return res;
          }

          // Browser / --serve fallback stores ONLY non-secret preferences, never API keys or tokens.
          const current = readFallbackLocalPrefs();
          const merged = applyPatchToFallbackPrefs(current, payload);
          writeFallbackLocalPrefs(merged);
          return null;
        } catch {
          return null;
        } finally {
          if (!decremented) pendingWrites = Math.max(0, pendingWrites - 1);
        }
      });
      syncQueue = task.catch(() => null);
      return task;
    }

    return {
      FALLBACK_PREFS_KEY,
      sync,
      save,
      isDesktopMode,
      replaceMapFromObject,
      getInstantApply,
      setInstantApply,
      getHideAiCursor,
      setHideAiCursor,
    };
  }

  function resolveInstantApply(prefs) {
    return typeof prefs?.instantApply === "boolean" ? prefs.instantApply : DEFAULT_INSTANT_APPLY;
  }

  function resolveHideAiCursor(prefs) {
    return typeof prefs?.hideAiCursor === "boolean" ? prefs.hideAiCursor : DEFAULT_HIDE_AI_CURSOR;
  }

  host.__CONSORSOFFICE_COPILOT_PREFS__ = {
    FALLBACK_PREFS_KEY,
    DEFAULT_INSTANT_APPLY,
    DEFAULT_HIDE_AI_CURSOR,
    MAX_PREFS_STORAGE_BYTES,
    resolveInstantApply,
    resolveHideAiCursor,
    createCopilotPrefsStore,
    replaceMapFromObject,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
