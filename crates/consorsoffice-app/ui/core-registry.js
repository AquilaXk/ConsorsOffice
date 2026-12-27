// ConsorsOffice WebUI core namespace & chunk registry.
// Consolidates domain module registrations under a single canonical root (`host.__CONSORSOFFICE__`)
// while providing backward-compatible accessor bridges for legacy `__CONSORSOFFICE_*__` globals.

(function (host) {
  "use strict";

  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const LEGACY_PREFIX = "__CONSORSOFFICE_";
  const LEGACY_SUFFIX = "__";

  const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function assertSafeKey(value, label) {
    if (typeof value !== "string" || value.length === 0 || FORBIDDEN_KEYS.has(value)) {
      throw new TypeError("Invalid " + label + " key: " + String(value));
    }
    return value;
  }

  function legacyKeyToName(legacyKey, domain) {
    let inner = legacyKey;
    if (inner.startsWith(LEGACY_PREFIX)) inner = inner.slice(LEGACY_PREFIX.length);
    if (inner.endsWith(LEGACY_SUFFIX)) inner = inner.slice(0, -LEGACY_SUFFIX.length);
    const domainPrefix = String(domain || "")
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .toUpperCase() + "_";
    if (domainPrefix.length > 1 && inner.startsWith(domainPrefix)) {
      inner = inner.slice(domainPrefix.length);
    }
    const parts = inner.toLowerCase().split("_").filter(Boolean);
    if (parts.length === 0) return "module";
    return parts[0] + parts.slice(1).map((p) => p[0].toUpperCase() + p.slice(1)).join("");
  }

  const domains = Object.create(null);
  const domainMaps = new Map();
  const legacyBridges = new Map();
  const chunkLoaders = new Map();
  const loadedChunks = new Map();

  function ensureDomain(domain) {
    assertSafeKey(domain, "domain");
    let bucket = domains[domain];
    if (!bucket) {
      bucket = Object.create(null);
      domains[domain] = bucket;
      domainMaps.set(domain, new Map());
    }
    return bucket;
  }

  function attachLegacyBridge(legacyGlobalKey, domain, name) {
    assertSafeKey(legacyGlobalKey, "legacyGlobalKey");
    const desc = Object.getOwnPropertyDescriptor(host, legacyGlobalKey);
    const bucket = ensureDomain(domain);
    const map = domainMaps.get(domain);
    if (!desc || desc.configurable) {
      Object.defineProperty(host, legacyGlobalKey, {
        configurable: true,
        enumerable: true,
        get() {
          return bucket[name];
        },
        set(next) {
          bucket[name] = next;
          map.set(name, next);
        },
      });
    } else {
      host[legacyGlobalKey] = map.get(name);
    }
    legacyBridges.set(legacyGlobalKey, { key: legacyGlobalKey, domain, name });
  }

  function registerModule(domain, name, api, legacyGlobalKey) {
    assertSafeKey(domain, "domain");
    assertSafeKey(name, "module");
    const bucket = ensureDomain(domain);
    const map = domainMaps.get(domain);
    bucket[name] = api;
    map.set(name, api);
    if (typeof legacyGlobalKey === "string" && legacyGlobalKey.length > 0) {
      attachLegacyBridge(legacyGlobalKey, domain, name);
    }
    return api;
  }

  function bridgeLegacyGlobal(domain, legacyGlobalKey, explicitName) {
    assertSafeKey(domain, "domain");
    assertSafeKey(legacyGlobalKey, "legacyGlobalKey");
    if (!Object.prototype.hasOwnProperty.call(host, legacyGlobalKey)) return undefined;
    const value = host[legacyGlobalKey];
    const name = explicitName || legacyKeyToName(legacyGlobalKey, domain);
    return registerModule(domain, name, value, legacyGlobalKey);
  }

  function getModule(domain, name) {
    const map = domainMaps.get(domain);
    return map ? map.get(name) : undefined;
  }

  function hasModule(domain, name) {
    const map = domainMaps.get(domain);
    return Boolean(map && map.has(name));
  }

  function listDomains() {
    return Array.from(domainMaps.keys()).sort(compareCodeUnits);
  }

  function listModules(domain) {
    if (domain !== undefined) {
      const map = domainMaps.get(domain);
      return map ? Array.from(map.keys()).sort(compareCodeUnits) : [];
    }
    const all = [];
    for (const [dom, map] of domainMaps.entries()) {
      for (const mod of map.keys()) all.push(dom + "." + mod);
    }
    return all.sort(compareCodeUnits);
  }

  function listLegacyBridges() {
    return Array.from(legacyBridges.values()).sort((a, b) => compareCodeUnits(a.key, b.key));
  }

  function registerChunkLoader(chunkId, loaderFn) {
    assertSafeKey(chunkId, "chunkId");
    if (typeof loaderFn !== "function") {
      throw new TypeError("Chunk loader must be a function for " + chunkId);
    }
    chunkLoaders.set(chunkId, loaderFn);
  }

  function markChunkLoaded(chunkId, meta) {
    assertSafeKey(chunkId, "chunkId");
    const entry = {
      id: chunkId,
      domain: meta?.domain || "",
      files: Array.isArray(meta?.files) ? meta.files.slice() : [],
      bridgedGlobals: Array.isArray(meta?.bridgedGlobals) ? meta.bridgedGlobals.slice() : [],
    };
    loadedChunks.set(chunkId, entry);
    return entry;
  }

  function isChunkLoaded(chunkId) {
    return loadedChunks.has(chunkId);
  }

  function getLoadedChunk(chunkId) {
    return loadedChunks.get(chunkId) || null;
  }

  function ensureChunk(chunkId) {
    if (loadedChunks.has(chunkId)) return Promise.resolve(true);
    const loader = chunkLoaders.get(chunkId);
    if (typeof loader !== "function") {
      return Promise.reject(new Error("Unknown UI chunk: " + String(chunkId)));
    }
    return Promise.resolve(loader());
  }

  function stats() {
    let moduleCount = 0;
    for (const map of domainMaps.values()) moduleCount += map.size;
    return {
      version: 1,
      domainCount: domainMaps.size,
      moduleCount,
      legacyBridgeCount: legacyBridges.size,
      loadedChunks: Array.from(loadedChunks.keys()).sort(compareCodeUnits),
    };
  }

  const namespace = {
    version: 1,
    domains,
    registerModule,
    bridgeLegacyGlobal,
    getModule,
    hasModule,
    listDomains,
    listModules,
    listLegacyBridges,
    registerChunkLoader,
    markChunkLoaded,
    isChunkLoaded,
    getLoadedChunk,
    ensureChunk,
    stats,
  };

  Object.defineProperty(host, "__CONSORSOFFICE__", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: namespace,
  });

  registerModule("core", "registry", namespace, "__CONSORSOFFICE_CORE_REGISTRY__");
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
