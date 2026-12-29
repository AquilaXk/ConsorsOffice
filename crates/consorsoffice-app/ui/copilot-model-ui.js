// ConsorsOffice 코파일럿 공급자·모델 선택 팝업 메뉴(참조 채팅 UI 목록 스타일; see THIRD_PARTY_NOTICES.md) 및 API/로컬 엔드포인트 설정 대화상자 (PD-253, PD-388).

(function (host) {
  "use strict";

  const CUSTOM_MODEL_SENTINEL = "__custom__";
  const ENDPOINT_QUERY_RE = /^api-version=[A-Za-z0-9._-]{1,64}$/;
  const AZURE_URL_PLACEHOLDER = "https://<리소스>.openai.azure.com/openai/deployments/<배포>?api-version=2024-10-21";

  function hasUnsafeEndpointChars(url) {
    if (typeof url !== "string" || !url || /[\\@#%\s]/.test(url)) return true;
    for (let i = 0; i < url.length; i += 1) {
      const code = url.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f) return true;
    }
    return false;
  }

  function parsePort(raw) {
    if (!/^[1-9]\d{0,4}$/.test(raw)) return 0;
    const n = Number(raw);
    return n >= 1 && n <= 65535 ? n : 0;
  }

  function isValidIpv4Octet(seg) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(seg)) return false;
    const n = Number(seg);
    return n >= 0 && n <= 255;
  }

  function isValidUlaIpv6(inner) {
    if (!inner || inner.includes(".") || inner.includes("%") || !/^[0-9a-f:]+$/i.test(inner)) return false;
    if (inner.includes(":::") || (inner.match(/::/g) || []).length > 1) return false;
    const parts = inner.split(":");
    if (parts.length > 8) return false;
    return /^f[cd][0-9a-f]{2}$/i.test(parts[0]);
  }

  function isValidLanHostOrIp(host) {
    if (host.startsWith("[") && host.endsWith("]")) {
      const inner = host.slice(1, -1).toLowerCase();
      return inner === "::1" || isValidUlaIpv6(inner);
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const octets = host.split(".");
      if (!octets.every(isValidIpv4Octet)) return false;
      const [a, b, c, d] = octets.map(Number);
      return (a === 127 && b === 0 && c === 0 && d === 1)
        || a === 10
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168);
    }
    const lower = host.replace(/\.$/, "").toLowerCase();
    if (!lower || lower.endsWith(".arpa") || lower.includes("..") || !/^[a-z0-9.-]+$/.test(lower)) return false;
    if (lower.startsWith(".") || lower.startsWith("-") || lower.endsWith("-")) return false;
    const segs = lower.split(".");
    if (segs.every((s) => s && (/^\d+$/.test(s) || s.startsWith("0x")))) return false;
    return true;
  }

  function isValidLocalEndpoint(url, allowLan = false) {
    const trimmed = String(url || "").trim();
    if (hasUnsafeEndpointChars(trimmed) || !/^http:\/\//i.test(trimmed)) return false;
    const qIdx = trimmed.indexOf("?");
    const beforeQuery = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
    if (qIdx >= 0 && !ENDPOINT_QUERY_RE.test(trimmed.slice(qIdx + 1))) return false;
    const rest = beforeQuery.slice(7);
    const slashIdx = rest.indexOf("/");
    const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    if (!authority) return false;
    let host = "";
    let portRaw = "";
    if (authority.startsWith("[")) {
      const closeIdx = authority.indexOf("]");
      if (closeIdx < 0 || authority[closeIdx + 1] !== ":") return false;
      host = authority.slice(0, closeIdx + 1);
      portRaw = authority.slice(closeIdx + 2);
    } else {
      const colonIdx = authority.indexOf(":");
      if (colonIdx <= 0 || authority.indexOf(":", colonIdx + 1) >= 0) return false;
      host = authority.slice(0, colonIdx);
      portRaw = authority.slice(colonIdx + 1);
    }
    if (!parsePort(portRaw)) return false;
    if (!allowLan) return host === "127.0.0.1" || host === "[::1]";
    return isValidLanHostOrIp(host);
  }

  function validateRemoteHttpsUrl(url) {
    const trimmed = String(url || "").trim();
    if (hasUnsafeEndpointChars(trimmed)) return { ok: false, reason: "scheme" };
    const qIdx = trimmed.indexOf("?");
    const base = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
    if (qIdx >= 0 && !ENDPOINT_QUERY_RE.test(trimmed.slice(qIdx + 1))) {
      return { ok: false, reason: "query" };
    }
    if (!/^https:\/\/[^/?#\s]+/i.test(base)) return { ok: false, reason: "scheme" };
    return { ok: true };
  }

  function dispatchChange(el) {
    if (!el) return;
    const ev = typeof host.Event === "function"
      ? new host.Event("change", { bubbles: true })
      : { type: "change", target: el };
    el.dispatchEvent(ev);
  }

  function createCopilotModelUi({ document, invokeIpc, isRunning, onChanged }) {
    const catalog = host.__CONSORSOFFICE_COPILOT_CATALOG__;
    const prefsStore = host.__CONSORSOFFICE_COPILOT_PREFS__?.createCopilotPrefsStore?.({ catalog });
    const byId = (id) => document.getElementById(id);

    let isMenuOpen = false;
    let providerKind = "";
    let providerBaseUrl = "";
    let providerModel = "";
    let reasoningEffort = catalog.DEFAULT_REASONING_EFFORT;
    let allowLanLocal = false;
    let useSystemProxy = true;
    let systemProxyDetected = false;
    let enterprisePolicy = null;
    let dialogDirty = false;
    let dialogOverrideKind = "";
    let suppressingDialogDirty = false;
    const keychainUi = host.__CONSORSOFFICE_COPILOT_KEYCHAIN_UI__?.createKeychainUiController?.({
      document,
      isDesktopMode: () => Boolean(prefsStore?.isDesktopMode?.()),
      isDialogDirty: () => dialogDirty,
      onDirty: () => { dialogDirty = true; },
    }) || null;
    const instructions = host.__CONSORSOFFICE_COPILOT_INSTRUCTIONS__?.createCopilotInstructions?.({ document }) || null;

    const withSuppressedDirty = (fn) => {
      const prev = suppressingDialogDirty;
      suppressingDialogDirty = true;
      try {
        return fn();
      } finally {
        suppressingDialogDirty = prev;
      }
    };

    const keysByProvider = new Map();
    // The address each saved key was entered for: a key is sent to that address only (PD-253).
    const keyUrlsByProvider = new Map();
    const urlsByProvider = new Map();
    const modelsByProvider = new Map();
    const fastModelsByProvider = new Map();
    const discoveredByProvider = new Map();

    const keyFor = (kind, baseUrl) => (keyUrlsByProvider.get(kind) === baseUrl ? keysByProvider.get(kind) || "" : "");

    const policyProviderUrlValid = (provider, baseUrl) => {
      if (!provider || !baseUrl || !catalog.getProvider(provider)) return false;
      if (provider === "ollama" || provider === "lmstudio" || provider === "local_http") return isValidLocalEndpoint(baseUrl, false);
      return validateRemoteHttpsUrl(baseUrl).ok;
    };

    const isLoopbackOnly = () => enterprisePolicy?.networkMode === "loopback_only";
    const isProxyLockedByAdmin = () => enterprisePolicy?.proxyLockedByAdmin === true;

    const isEnterpriseLocked = () => Boolean(
      enterprisePolicy?.lockProvider
      && policyProviderUrlValid(enterprisePolicy.provider, enterprisePolicy.baseUrl)
      && enterprisePolicy.model,
    );

    function syncEnterpriseControls() {
      const dlg = byId("copilot-model-dialog");
      if (!dlg?.open) return;
      const locked = isEnterpriseLocked();
      for (const id of ["copilot-provider-kind", "copilot-provider-url", "copilot-provider-model", "copilot-provider-preset", "btn-copilot-fetch-models"]) {
        const el = byId(id);
        if (!el) continue;
        el.disabled = locked;
        if (locked) el.setAttribute("aria-disabled", "true");
        else el.removeAttribute("aria-disabled");
      }
      const lanToggle = byId("copilot-lan-local-toggle");
      if (lanToggle) {
        const loopbackOnly = isLoopbackOnly();
        lanToggle.disabled = loopbackOnly;
        if (loopbackOnly) {
          lanToggle.checked = false;
          lanToggle.setAttribute("aria-disabled", "true");
        } else {
          lanToggle.removeAttribute("aria-disabled");
        }
      }
      const proxyToggle = byId("copilot-system-proxy-toggle");
      if (proxyToggle) {
        const proxyLocked = isProxyLockedByAdmin();
        proxyToggle.disabled = proxyLocked;
        if (proxyLocked) {
          proxyToggle.checked = true;
          proxyToggle.setAttribute("aria-disabled", "true");
        } else {
          proxyToggle.removeAttribute("aria-disabled");
        }
      }
      const row = byId("copilot-enterprise-row");
      const summary = byId("copilot-enterprise-summary");
      if (row) row.hidden = !enterprisePolicy;
      if (summary) {
        if (!enterprisePolicy) {
          summary.textContent = "";
        } else {
          const parts = ["관리자 정책"];
          if (locked) parts.push("제공자·모델 고정");
          else if (enterprisePolicy.provider) parts.push("기본 제공자 지정");
          if (enterprisePolicy.proxyConfigured) parts.push("사내 프록시");
          if (enterprisePolicy.caBundleConfigured) parts.push("사용자 CA 인증서");
          summary.textContent = parts.join(" · ");
        }
      }
    }

    function applyEnterprisePolicy() {
      const p = enterprisePolicy;
      if (!p) {
        syncEnterpriseControls();
        return;
      }
      if (isEnterpriseLocked()) {
        providerKind = p.provider;
        providerModel = p.model;
        providerBaseUrl = p.baseUrl;
        urlsByProvider.set(p.provider, p.baseUrl);
        modelsByProvider.set(p.provider, p.model);
      } else if (!providerKind && policyProviderUrlValid(p.provider, p.baseUrl) && p.model) {
        providerKind = p.provider;
        providerModel = p.model;
        providerBaseUrl = p.baseUrl;
        urlsByProvider.set(p.provider, p.baseUrl);
        modelsByProvider.set(p.provider, p.model);
      }
      syncEnterpriseControls();
    }

    function isConfigured() {
      if (!providerKind || !providerModel) return false;
      const prov = catalog.getProvider(providerKind);
      if (!prov) return false;
      return !prov.requiresKey || Boolean(keysByProvider.get(providerKind));
    }

    function syncModelButton() {
      const modelBtn = byId("btn-copilot-model");
      const modelText = byId("copilot-model-btn-text");
      if (!modelBtn) return;
      const label = catalog.formatButtonLabel(providerKind, providerModel, reasoningEffort, discoveredByProvider);
      if (modelText) modelText.textContent = label;
      else modelBtn.textContent = label;
      modelBtn.disabled = Boolean(isRunning?.());
      modelBtn.setAttribute("aria-expanded", isMenuOpen ? "true" : "false");
      const prov = catalog.getProvider(providerKind);
      modelBtn.setAttribute(
        "title",
        prov && providerModel ? `${prov.label} · ${providerModel}` : "모델 선택"
      );
    }

    function currentProviderPayload() {
      const locked = isEnterpriseLocked();
      const kind = locked ? enterprisePolicy.provider : providerKind;
      const baseUrl = locked ? enterprisePolicy.baseUrl : providerBaseUrl;
      const model = locked ? enterprisePolicy.model : providerModel;
      const canReason = catalog.supportsReasoning(kind, model, discoveredByProvider);
      return {
        kind,
        baseUrl,
        model,
        apiKey: kind ? keyFor(kind, baseUrl) : "",
        reasoningEffort: canReason ? reasoningEffort : "",
        allowLanLocal: Boolean(allowLanLocal && !isLoopbackOnly()),
      };
    }

    function syncOpenDialogFields() {
      const dlg = byId("copilot-model-dialog");
      if (!dlg?.open) return;
      const keyInput = byId("copilot-provider-key");
      const hasTypedKey = Boolean(String(keyInput?.value || "").trim());
      if (!dialogDirty && !dialogOverrideKind && !hasTypedKey) {
        withSuppressedDirty(() => {
          const locked = isEnterpriseLocked();
          const targetKind = locked ? enterprisePolicy.provider : (providerKind || "openai");
          const prov = catalog.getProvider(targetKind) || catalog.PROVIDERS[0];
          const kindSelect = byId("copilot-provider-kind");
          const urlInput = byId("copilot-provider-url");
          const modelInput = byId("copilot-provider-model");
          const effortSelect = byId("copilot-reasoning-effort");
          if (kindSelect) {
            kindSelect.value = prov.id;
            host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(kindSelect);
          }
          if (urlInput) {
            urlInput.value = locked
              ? enterprisePolicy.baseUrl
              : providerKind
                ? (providerBaseUrl || urlsByProvider.get(prov.id) || prov.defaultBaseUrl)
                : (urlsByProvider.get(prov.id) || prov.defaultBaseUrl);
          }
          const knownModels = catalog.discoveredModelsFor(prov.id, discoveredByProvider);
          if (modelInput) {
            modelInput.value = locked
              ? enterprisePolicy.model
              : providerKind
                ? (providerModel || modelsByProvider.get(prov.id) || knownModels[0]?.id || "")
                : (modelsByProvider.get(prov.id) || knownModels[0]?.id || "");
          }
          if (effortSelect) {
            effortSelect.value = reasoningEffort || catalog.DEFAULT_REASONING_EFFORT;
            host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(effortSelect);
          }
          const lanToggle = byId("copilot-lan-local-toggle");
          if (lanToggle) lanToggle.checked = isLoopbackOnly() ? false : allowLanLocal;
          const proxyToggle = byId("copilot-system-proxy-toggle");
          if (proxyToggle) proxyToggle.checked = isProxyLockedByAdmin() ? true : useSystemProxy;
          const applyModeSel = byId("copilot-apply-mode");
          if (applyModeSel && prefsStore) {
            applyModeSel.value = prefsStore.getInstantApply() ? "instant" : "playback";
            host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(applyModeSel);
          }
          syncDialogInputs(false);
        });
        return;
      }
      const curKind = byId("copilot-provider-kind")?.value || providerKind || "openai";
      if (keyInput) keyInput.placeholder = keysByProvider.get(curKind) ? "저장됨" : "";
      const clearBtn = byId("btn-copilot-clear-key");
      if (clearBtn) clearBtn.hidden = !keysByProvider.get(curKind);
      syncEnterpriseControls();
    }

    function applySyncedState(snap) {
      if (!snap) return;
      const replaceMap = host.__CONSORSOFFICE_COPILOT_PREFS__?.replaceMapFromObject;
      if (!replaceMap) return;
      providerKind = snap.activeProvider || "";
      providerModel = snap.activeModel || "";
      reasoningEffort = snap.reasoningEffort || catalog.DEFAULT_REASONING_EFFORT;
      allowLanLocal = snap.allowLanLocal === true;
      useSystemProxy = typeof snap.useSystemProxy === "boolean" ? snap.useSystemProxy : true;
      systemProxyDetected = Boolean(snap.systemProxyDetected);
      replaceMap(urlsByProvider, snap.urlsByProvider);
      replaceMap(modelsByProvider, snap.modelsByProvider);
      replaceMap(fastModelsByProvider, snap.fastModelsByProvider);
      if (snap.includeSecrets) {
        replaceMap(keysByProvider, snap.keysByProvider);
        replaceMap(keyUrlsByProvider, snap.keyUrlsByProvider);
        replaceMap(discoveredByProvider, snap.discoveredByProvider);
      }
      keychainUi?.applySnapshot(snap);
      enterprisePolicy = snap.enterprise && typeof snap.enterprise === "object" && !Array.isArray(snap.enterprise) ? snap.enterprise : null;
      const prov = catalog.getProvider(providerKind);
      providerBaseUrl = providerKind ? (urlsByProvider.get(providerKind) || prov?.defaultBaseUrl || "") : "";
      applyEnterprisePolicy();
      if (isMenuOpen) {
        const groupEl = byId("copilot-model-menu-group");
        const prevIdx = groupEl
          ? Array.from(groupEl.querySelectorAll("button")).indexOf(document.activeElement)
          : -1;
        renderMenu();
        if (prevIdx >= 0 && groupEl) {
          const nextBtns = groupEl.querySelectorAll("button");
          nextBtns[Math.min(prevIdx, Math.max(0, nextBtns.length - 1))]?.focus?.();
        }
      }
      syncOpenDialogFields();
      syncModelButton();
      onChanged?.();
    }

    const syncSharedState = () => (prefsStore ? prefsStore.sync(applySyncedState) : Promise.resolve(false));
    const persistSharedPatch = (patchOrBuilder) =>
      (prefsStore ? prefsStore.save(patchOrBuilder, { applyMerged: applySyncedState }) : Promise.resolve(null));

    function setFastModel(modelId, kind = providerKind) {
      if (isEnterpriseLocked()) return "";
      const targetKind = String(kind || providerKind || "").trim();
      if (!targetKind) return "";
      const clean = String(modelId || "").trim();
      if (clean) fastModelsByProvider.set(targetKind, clean);
      else fastModelsByProvider.delete(targetKind);
      void persistSharedPatch({ fastModelsByProvider: { [targetKind]: clean } });
      return clean;
    }

    function getFastModel(kind = providerKind) {
      return fastModelsByProvider.get(String(kind || providerKind || "")) || "";
    }

    function getFastProviderPayload() {
      const base = currentProviderPayload();
      if (isEnterpriseLocked() || !base.kind || !base.model) return base;
      const overrideId = fastModelsByProvider.get(base.kind) || "";
      const fastId = overrideId || catalog.findFastSiblingModel?.(base.kind, base.model, discoveredByProvider) || "";
      if (!fastId || fastId === base.model) return base;
      const canReason = catalog.supportsReasoning(base.kind, fastId, discoveredByProvider);
      return {
        ...base,
        model: fastId,
        reasoningEffort: canReason ? "low" : "",
      };
    }

    function closeMenu(restoreFocus = false) {
      const menu = byId("copilot-model-menu");
      const trigger = byId("btn-copilot-model");
      if (!menu || !isMenuOpen) return;
      isMenuOpen = false;
      menu.hidden = true;
      trigger?.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger?.focus?.();
    }

    function positionMenu() {
      const menu = byId("copilot-model-menu");
      const trigger = byId("btn-copilot-model");
      if (!menu || !trigger || typeof trigger.getBoundingClientRect !== "function") return;
      const rect = trigger.getBoundingClientRect();
      const vh = Number(host.innerHeight) || 800;
      // 높이는 자리가 넓은 쪽에 맞추고, 쪽은 flip(`copilot-popup-menu.js` `placeMenu`)이 정한다.
      const availAbove = Math.max(220, Math.min(620, Math.round(rect.top - 18)));
      const availBelow = Math.max(220, Math.min(620, Math.round(vh - rect.bottom - 18)));
      menu.style.maxHeight = Math.max(availAbove, availBelow) + "px";
      menu.style.right = "auto";
      host.__CONSORSOFFICE_COPILOT_POPUP__.placeMenu({ view: host, menu, box: rect, preferred: availAbove >= availBelow ? "up" : "down", align: "start" });
    }

    function applyMenuRolesFallback(groupEl) {
      if (!groupEl) return;
      groupEl.setAttribute("role", "menu");
      groupEl.querySelectorAll("button:not([role])").forEach((btn) => {
        btn.setAttribute("role", "menuitem");
      });
    }

    async function discoverModelsLive(kind, baseUrl, apiKey, optional = false, allowLanOverride = undefined) {
      if (!kind) return [];
      const prov = catalog.getProvider(kind);
      if (!prov || (prov.requiresKey && !apiKey)) return [];
      const effectiveAllowLan = isLoopbackOnly()
        ? false
        : (typeof allowLanOverride === "boolean" ? allowLanOverride : allowLanLocal);
      const res = await invokeIpc(
        "run_smart_assistant",
        JSON.stringify({
          action: "copilot_list_models",
          discover: true,
          optional,
          provider: {
            kind,
            baseUrl: baseUrl || prov.defaultBaseUrl,
            model: modelsByProvider.get(kind) || "",
            apiKey: apiKey || "",
            allowLanLocal: effectiveAllowLan,
          },
        })
      );
      const list = Array.isArray(res?.models) ? res.models : [];
      if (list.length > 0) {
        discoveredByProvider.set(kind, list);
        if (isMenuOpen) {
        const groupEl = byId("copilot-model-menu-group");
        const prevIdx = groupEl
          ? Array.from(groupEl.querySelectorAll("button")).indexOf(document.activeElement)
          : -1;
        renderMenu();
        if (prevIdx >= 0 && groupEl) {
          const nextBtns = groupEl.querySelectorAll("button");
          nextBtns[Math.min(prevIdx, Math.max(0, nextBtns.length - 1))]?.focus?.();
        }
      }
        syncModelButton();
        void persistSharedPatch(() => ({
          discoveredUpdates: { [kind]: discoveredByProvider.get(kind) || list },
        }));
      }
      return list;
    }

    function appendMenuChoice(container, { checked, titleText, subText, hintText, dataset, onSelect }) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitemradio");
      btn.setAttribute("aria-checked", checked ? "true" : "false");
      if (dataset) {
        for (const [k, v] of Object.entries(dataset)) btn.dataset[k] = v;
      }
      const body = document.createElement("span");
      body.className = "eo-copilot-menu-item-body";
      const title = document.createElement("span");
      title.className = "eo-copilot-menu-item-title";
      title.textContent = titleText;
      body.appendChild(title);
      if (subText) {
        const sub = document.createElement("span");
        sub.className = "eo-copilot-menu-item-sub";
        sub.textContent = subText;
        body.appendChild(sub);
      }
      btn.appendChild(body);
      if (hintText) {
        const hint = document.createElement("span");
        hint.className = "eo-copilot-menu-hint";
        hint.setAttribute("aria-hidden", "true");
        hint.textContent = hintText;
        btn.appendChild(hint);
      }
      btn.addEventListener("click", onSelect);
      container.appendChild(btn);
    }

    function selectProviderModel(kind, modelId) {
      if (isEnterpriseLocked()) return;
      const prov = catalog.getProvider(kind);
      if (!prov || !modelId) return;
      providerKind = kind;
      providerModel = modelId;
      providerBaseUrl = urlsByProvider.get(kind) || prov.defaultBaseUrl;
      modelsByProvider.set(kind, providerModel);
      closeMenu(false);
      syncModelButton();
      onChanged?.();
      void persistSharedPatch({
        activeProvider: providerKind,
        activeModel: providerModel,
        ...(providerBaseUrl ? { urlsByProvider: { [kind]: providerBaseUrl } } : {}),
        modelsByProvider: { [kind]: providerModel },
      });
    }

    async function handleQuickLocalSelect(kind) {
      const prov = catalog.getProvider(kind);
      if (!prov) return;
      const savedModel = modelsByProvider.get(kind);
      const cached = catalog.discoveredModelsFor(kind, discoveredByProvider);
      if (cached.length > 0 || savedModel) {
        selectProviderModel(kind, savedModel || cached[0].id);
        return;
      }
      try {
        const list = await discoverModelsLive(kind, urlsByProvider.get(kind) || prov.defaultBaseUrl, "", true);
        if (list.length > 0) {
          selectProviderModel(kind, list[0].id);
          return;
        }
      } catch {
        // Fall through to Model Settings when local server is not running or returns empty list.
      }
      closeMenu(false);
      openDialog(kind, "", `${prov.label}에서 실행 중인 모델을 불러오거나 모델 ID를 입력해 주세요.`);
    }

    function configuredProviderKinds() {
      if (isEnterpriseLocked()) return [enterprisePolicy.provider];
      return catalog.PROVIDERS.filter((p) => (
        p.requiresKey
          ? Boolean(keysByProvider.get(p.id))
          : catalog.discoveredModelsFor(p.id, discoveredByProvider).length > 0 || Boolean(modelsByProvider.get(p.id))
      )).map((p) => p.id);
    }

    function createMenuHeading(title) {
      const heading = document.createElement("div");
      heading.className = "eo-copilot-menu-heading";
      heading.textContent = title;
      return heading;
    }

    function resolveProviderMenuModels(kind) {
      if (isEnterpriseLocked() && kind === enterprisePolicy.provider) {
        return [{
          id: enterprisePolicy.model,
          name: enterprisePolicy.model,
          contextWindow: 0,
          supportsReasoning: catalog.supportsReasoning(kind, enterprisePolicy.model, discoveredByProvider),
        }];
      }
      const list = [...catalog.discoveredModelsFor(kind, discoveredByProvider)];
      const activeId = kind === providerKind ? providerModel : modelsByProvider.get(kind);
      if (activeId && !list.some((m) => m.id === activeId)) {
        list.unshift({
          id: activeId,
          name: activeId,
          contextWindow: 0,
          supportsReasoning: catalog.supportsReasoning(kind, activeId, discoveredByProvider),
        });
      }
      return list;
    }

    function buildConfiguredModelSections(configuredKinds) {
      const items = [];
      for (const kind of configuredKinds) {
        const prov = catalog.getProvider(kind);
        if (!prov) continue;
        const models = resolveProviderMenuModels(kind);
        if (models.length === 0) continue;

        items.push(createMenuHeading(prov.label));
        const group = document.createElement("div");
        group.className = "eo-copilot-company-list";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", prov.label);
        for (const m of models) {
          const ctx = catalog.formatContextWindow(m.contextWindow);
          const sub = [m.id !== m.name ? m.id : "", ctx ? `${ctx} 컨텍스트` : ""].filter(Boolean).join(" · ");
          appendMenuChoice(group, {
            checked: providerKind === kind && providerModel === m.id,
            titleText: m.name,
            subText: sub,
            dataset: { quickKind: kind, quickModel: m.id },
            onSelect: () => selectProviderModel(kind, m.id),
          });
        }
        items.push(group, document.createElement("hr"));
      }
      return items;
    }

    function buildEffortSection() {
      if (!catalog.supportsReasoning(providerKind, providerModel, discoveredByProvider)) return [];
      const group = document.createElement("div");
      group.className = "eo-copilot-effort-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "추론 수준");
      for (const eff of catalog.REASONING_EFFORTS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "menuitemradio");
        btn.setAttribute("aria-checked", reasoningEffort === eff.value ? "true" : "false");
        btn.dataset.effortChoice = eff.value;
        const span = document.createElement("span");
        span.className = "eo-copilot-effort-label";
        span.textContent = eff.label;
        btn.appendChild(span);
        btn.addEventListener("click", () => {
          reasoningEffort = eff.value;
          closeMenu(false);
          syncModelButton();
          onChanged?.();
          void persistSharedPatch({ reasoningEffort });
        });
        group.appendChild(btn);
      }
      return [createMenuHeading("추론 수준"), group, document.createElement("hr")];
    }

    function buildQuickProviderSection(configuredKinds) {
      if (isEnterpriseLocked()) return [];
      const remaining = catalog.QUICK_PROVIDER_ITEMS.filter((it) => !configuredKinds.includes(it.kind));
      if (remaining.length === 0) return [];
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "제공자 선택");
      for (const item of remaining) {
        const prov = catalog.getProvider(item.kind);
        if (!prov) continue;
        const needsKey = prov.requiresKey && !keysByProvider.get(item.kind);
        appendMenuChoice(group, {
          checked: false,
          titleText: item.title,
          subText: item.subtitle,
          hintText: needsKey ? "키 필요" : "로컬 조회",
          dataset: { quickKind: item.kind },
          onSelect: () => {
            if (needsKey) {
              closeMenu(false);
              openDialog(item.kind);
              return;
            }
            void handleQuickLocalSelect(item.kind);
          },
        });
      }
      return [createMenuHeading(configuredKinds.length > 0 ? "다른 제공자 연결" : "제공자 선택"), group];
    }

    function makeFooterButton(id, label, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = id;
      btn.className = "eo-copilot-menu-action";
      const txt = document.createElement("span");
      txt.className = "eo-copilot-menu-action-label";
      txt.textContent = label;
      btn.appendChild(txt);
      btn.addEventListener("click", onClick);
      return btn;
    }

    function renderMenu() {
      const groupEl = byId("copilot-model-menu-group");
      if (!groupEl) return;

      const scrollWrap = document.createElement("div");
      scrollWrap.className = "eo-copilot-menu-scroll";
      const configuredKinds = configuredProviderKinds();
      const scrollItems = [
        ...buildConfiguredModelSections(configuredKinds),
        ...buildEffortSection(),
        ...buildQuickProviderSection(configuredKinds),
      ];
      if (scrollItems.at(-1)?.tagName === "HR") scrollItems.pop();
      scrollWrap.replaceChildren(...scrollItems);

      // 하단 고정 작업 영역: 스크롤에 잘리지 않도록 모델 목록과 분리한다.
      const footerWrap = document.createElement("div");
      footerWrap.className = "eo-copilot-menu-footer";
      const activeProv = catalog.getProvider(providerKind);
      if (activeProv && (!activeProv.requiresKey || keysByProvider.get(providerKind))) {
        footerWrap.appendChild(makeFooterButton("btn-copilot-menu-refresh", "모델 목록 새로 고침", () => {
          void discoverModelsLive(providerKind, providerBaseUrl, keyFor(providerKind, providerBaseUrl), true);
        }));
      }
      footerWrap.appendChild(makeFooterButton("btn-copilot-menu-manage", "모델 설정…", () => {
        closeMenu(false);
        openDialog();
      }));

      groupEl.replaceChildren(scrollWrap, document.createElement("hr"), footerWrap);
      applyMenuRolesFallback(groupEl);
    }

    function toggleMenu(enterWithKeyboard = false) {
      const menu = byId("copilot-model-menu");
      if (!menu || isRunning?.()) return;
      if (isMenuOpen) {
        closeMenu(enterWithKeyboard);
        return;
      }
      renderMenu();
      isMenuOpen = true;
      menu.hidden = false;
      positionMenu();
      byId("btn-copilot-model")?.setAttribute("aria-expanded", "true");
      byId("copilot-model-menu-group")?.querySelector("button:not([disabled])")?.focus?.();
      void syncSharedState();
    }

    function clearKeyField() {
      const keyInput = byId("copilot-provider-key");
      if (!keyInput) return;
      keyInput.value = "";
      keyInput.removeAttribute("value");
    }

    function populatePresetOptions(kind, currentModelId) {
      const presetSelect = byId("copilot-provider-preset");
      if (!presetSelect) return;
      const list = catalog.discoveredModelsFor(kind, discoveredByProvider);
      const opts = [];
      for (const m of list) {
        const opt = document.createElement("option");
        opt.value = m.id;
        const ctx = catalog.formatContextWindow(m.contextWindow);
        opt.textContent = ctx ? `${m.name} (${ctx})` : m.name;
        opts.push(opt);
      }
      const customOpt = document.createElement("option");
      customOpt.value = CUSTOM_MODEL_SENTINEL;
      customOpt.textContent = "직접 입력…";
      opts.push(customOpt);
      presetSelect.replaceChildren(...opts);
      const hasMatch = Boolean(currentModelId) && list.some((m) => m.id === currentModelId);
      presetSelect.value = hasMatch ? currentModelId : CUSTOM_MODEL_SENTINEL;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(presetSelect);
    }

    function syncDialogEffortState(kind, modelId) {
      const effortSelect = byId("copilot-reasoning-effort");
      if (!effortSelect) return;
      const list = catalog.discoveredModelsFor(kind, discoveredByProvider);
      const matched = list.find((m) => m.id === modelId);
      const explicitlyUnsupported = matched && matched.supportsReasoning === false;
      effortSelect.disabled = Boolean(explicitlyUnsupported);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(effortSelect);
    }

    function syncDialogInputs(applyDefaultsForKind = false) {
      withSuppressedDirty(() => {
        const locked = isEnterpriseLocked();
        const kind = locked ? enterprisePolicy.provider : (byId("copilot-provider-kind")?.value || "openai");
        const prov = catalog.getProvider(kind) || catalog.PROVIDERS[0];
        const urlInput = byId("copilot-provider-url");
        const modelInput = byId("copilot-provider-model");
        const keyInput = byId("copilot-provider-key");

        if (locked) {
          const kindSelect = byId("copilot-provider-kind");
          if (kindSelect) {
            kindSelect.value = enterprisePolicy.provider;
            host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(kindSelect);
          }
          if (urlInput) urlInput.value = enterprisePolicy.baseUrl;
          if (modelInput) modelInput.value = enterprisePolicy.model;
        } else if (applyDefaultsForKind) {
          const savedUrl = urlsByProvider.get(kind) ?? prov.defaultBaseUrl;
          const knownModels = catalog.discoveredModelsFor(kind, discoveredByProvider);
          const savedModel = modelsByProvider.get(kind) ?? (knownModels[0]?.id || "");
          if (urlInput) urlInput.value = savedUrl;
          if (modelInput) modelInput.value = savedModel;
          clearKeyField();
        }

        const curModel = String(modelInput?.value || "").trim();
        populatePresetOptions(kind, curModel);
        syncDialogEffortState(kind, curModel);

        if (urlInput) {
          urlInput.placeholder = kind === "azure_openai"
            ? AZURE_URL_PLACEHOLDER
            : (prov.defaultBaseUrl || (prov.isLocal ? "http://127.0.0.1:11434/v1" : "https://api.example.com/v1"));
        }
        if (keyInput) keyInput.placeholder = keysByProvider.get(kind) ? "저장됨" : "";
        const clearBtn = byId("btn-copilot-clear-key");
        if (clearBtn) clearBtn.hidden = !keysByProvider.get(kind);
        syncEnterpriseControls();
        keychainUi?.syncDialog();
      });
    }

    let lastDialogOpener = null;

    function restoreDialogFocus() {
      const target = lastDialogOpener;
      lastDialogOpener = null;
      const isVisibleTarget = (el) => Boolean(
        el
        && el !== document.body
        && el.isConnected !== false
        && typeof el.focus === "function"
        && (!el.closest || !el.closest("[hidden]")),
      );
      if (isVisibleTarget(target)) {
        target.focus();
        return;
      }
      const fallback = byId("btn-copilot-more") || byId("btn-copilot-model") || byId("copilot-input");
      if (isVisibleTarget(fallback)) fallback.focus();
    }

    function openDialog(overrideKind, overrideModel, initialStatus = "") {
      const dlg = byId("copilot-model-dialog");
      if (!dlg || typeof dlg.showModal !== "function") return;
      const active = document.activeElement;
      const moreMenuEl = byId("copilot-more-menu");
      const modelMenuEl = byId("copilot-model-menu");
      if (moreMenuEl?.contains?.(active)) {
        lastDialogOpener = byId("btn-copilot-more") || byId("copilot-input") || null;
      } else if (modelMenuEl?.contains?.(active)) {
        lastDialogOpener = byId("btn-copilot-model") || byId("copilot-input") || null;
      } else if (active && active !== document.body) {
        lastDialogOpener = active;
      } else {
        lastDialogOpener = byId("btn-copilot-more") || byId("btn-copilot-model") || byId("copilot-input") || null;
      }
      dialogDirty = false;
      dialogOverrideKind = overrideKind || "";
      const locked = isEnterpriseLocked();
      const targetKind = locked ? enterprisePolicy.provider : (overrideKind || providerKind || "openai");
      const prov = catalog.getProvider(targetKind) || catalog.PROVIDERS[0];
      const kindSelect = byId("copilot-provider-kind");
      const urlInput = byId("copilot-provider-url");
      const modelInput = byId("copilot-provider-model");
      const effortSelect = byId("copilot-reasoning-effort");
      const statusEl = byId("copilot-model-status");

      withSuppressedDirty(() => {
        if (kindSelect) {
          kindSelect.value = prov.id;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(kindSelect);
        }
        if (urlInput) {
          urlInput.value = locked
            ? enterprisePolicy.baseUrl
            : overrideKind || !providerKind
              ? (urlsByProvider.get(prov.id) || prov.defaultBaseUrl)
              : (providerBaseUrl || prov.defaultBaseUrl);
        }
        const knownModels = catalog.discoveredModelsFor(prov.id, discoveredByProvider);
        if (modelInput) {
          modelInput.value = locked
            ? enterprisePolicy.model
            : overrideModel !== undefined
              ? overrideModel
              : (overrideKind || !providerKind
                  ? (modelsByProvider.get(prov.id) || knownModels[0]?.id || "")
                  : (providerModel || knownModels[0]?.id || ""));
        }
        if (effortSelect) {
          effortSelect.value = reasoningEffort || catalog.DEFAULT_REASONING_EFFORT;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(effortSelect);
        }
        const lanToggle = byId("copilot-lan-local-toggle");
        if (lanToggle) lanToggle.checked = isLoopbackOnly() ? false : allowLanLocal;
        const proxyToggle = byId("copilot-system-proxy-toggle");
        if (proxyToggle) proxyToggle.checked = isProxyLockedByAdmin() ? true : useSystemProxy;
        const applyModeSel = byId("copilot-apply-mode");
        if (applyModeSel && prefsStore) {
          applyModeSel.value = prefsStore.getInstantApply() ? "instant" : "playback";
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect(applyModeSel);
        }
        clearKeyField();
        syncDialogInputs(false);
        instructions?.syncDialog?.();
        if (statusEl) statusEl.textContent = initialStatus;
      });
      dlg.showModal();
      syncEnterpriseControls();
      if (prov.requiresKey && !keysByProvider.get(prov.id)) {
        byId("copilot-provider-key")?.focus?.();
      }
      void syncSharedState();
    }

    function closeDialog() {
      dialogDirty = false;
      dialogOverrideKind = "";
      clearKeyField();
      byId("copilot-model-dialog")?.close?.();
    }

    function readDraftProvider() {
      const locked = isEnterpriseLocked();
      const kind = locked ? enterprisePolicy.provider : (byId("copilot-provider-kind")?.value || "openai");
      const prov = catalog.getProvider(kind) || catalog.PROVIDERS[0];
      const rawUrl = locked ? enterprisePolicy.baseUrl : String(byId("copilot-provider-url")?.value || "").trim();
      const rawModel = locked ? enterprisePolicy.model : String(byId("copilot-provider-model")?.value || "").trim();
      const typedKey = String(byId("copilot-provider-key")?.value || "").trim();
      const effort = byId("copilot-reasoning-effort")?.value || catalog.DEFAULT_REASONING_EFFORT;
      const lanToggle = byId("copilot-lan-local-toggle");
      const proxyToggle = byId("copilot-system-proxy-toggle");
      const draftAllowLan = isLoopbackOnly() ? false : (lanToggle ? Boolean(lanToggle.checked) : allowLanLocal);
      const draftUseSystemProxy = isProxyLockedByAdmin() ? true : (proxyToggle ? Boolean(proxyToggle.checked) : useSystemProxy);
      const baseUrl = rawUrl || prov.defaultBaseUrl;
      const canReuseSavedKey = baseUrl === keyUrlsByProvider.get(kind);
      return {
        kind,
        prov,
        baseUrl,
        model: rawModel,
        typedKey,
        apiKey: typedKey || (canReuseSavedKey ? (keysByProvider.get(kind) || "") : ""),
        reasoningEffort: effort,
        allowLanLocal: draftAllowLan,
        useSystemProxy: draftUseSystemProxy,
      };
    }

    function validateDraftEndpoint(draft) {
      if (draft.prov.isLocal) {
        if (!draft.baseUrl || !isValidLocalEndpoint(draft.baseUrl, draft.allowLanLocal)) {
          if (!draft.allowLanLocal && draft.baseUrl && isValidLocalEndpoint(draft.baseUrl, true)) {
            return "사내망(LAN) 로컬 서버를 사용하려면 '사내망(LAN) 로컬 서버 허용'을 켜야 합니다.";
          }
          if (draft.allowLanLocal) {
            return "로컬 서버는 http://<루프백 또는 사내망 주소>:<포트> 형식만 허용됩니다.";
          }
          return "로컬 서버는 http://127.0.0.1:<포트> 또는 http://[::1]:<포트> 주소만 허용됩니다.";
        }
        return "";
      }
      const check = validateRemoteHttpsUrl(draft.baseUrl || "");
      if (!check.ok) {
        if (check.reason === "query") {
          return "엔드포인트 쿼리는 ?api-version=<값> 단일 파라미터만 허용됩니다.";
        }
        return "원격 제공자는 https:// 엔드포인트만 허용됩니다.";
      }
      return "";
    }

    async function fetchProviderModels() {
      const statusEl = byId("copilot-model-status");
      const draft = readDraftProvider();
      const urlErr = validateDraftEndpoint(draft);
      if (urlErr) {
        if (statusEl) statusEl.textContent = urlErr;
        return [];
      }
      if (draft.prov.requiresKey && !draft.apiKey) {
        if (statusEl) statusEl.textContent = `${draft.prov.label} API 키를 먼저 입력해 주세요.`;
        return [];
      }
      if (statusEl) statusEl.textContent = "사용 가능한 모델 목록을 불러오는 중…";
      try {
        const list = await withDraftNetworkPrefs(draft, () =>
          discoverModelsLive(draft.kind, draft.baseUrl, draft.apiKey, false, draft.allowLanLocal)
        );
        if (list.length > 0) {
          const modelInput = byId("copilot-provider-model");
          const nextModel = draft.model && list.some((m) => m.id === draft.model) ? draft.model : list[0].id;
          if (modelInput) modelInput.value = nextModel;
          populatePresetOptions(draft.kind, nextModel);
          syncDialogEffortState(draft.kind, nextModel);
          if (statusEl) statusEl.textContent = `사용 가능한 모델 ${list.length}개를 불러왔습니다.`;
        } else if (statusEl) {
          statusEl.textContent = "조회된 모델이 없습니다. 모델 ID를 직접 입력해 주세요.";
        }
        return list;
      } catch (err) {
        if (statusEl) statusEl.textContent = String(err?.message || "모델 목록 불러오기 실패");
        return [];
      }
    }

    async function withDraftNetworkPrefs(draft, fn) {
      const nextAllowLan = isLoopbackOnly() ? false : Boolean(draft.allowLanLocal);
      const nextUseProxy = isProxyLockedByAdmin() ? true : Boolean(draft.useSystemProxy);
      const needsSync = Boolean(prefsStore) && (nextAllowLan !== allowLanLocal || nextUseProxy !== useSystemProxy);
      if (!needsSync) return await fn();
      const prevAllowLan = allowLanLocal;
      const prevUseProxy = useSystemProxy;
      await prefsStore.save({ allowLanLocal: nextAllowLan, useSystemProxy: nextUseProxy });
      try {
        return await fn();
      } finally {
        await prefsStore.save({ allowLanLocal: prevAllowLan, useSystemProxy: prevUseProxy }).catch(() => {});
      }
    }

    async function testProviderConnection() {
      const statusEl = byId("copilot-model-status");
      const draft = readDraftProvider();
      const urlErr = validateDraftEndpoint(draft);
      if (urlErr) {
        if (statusEl) statusEl.textContent = urlErr;
        return;
      }
      if (draft.prov.requiresKey && !draft.apiKey) {
        if (statusEl) statusEl.textContent = `${draft.prov.label} API 키를 먼저 입력해 주세요.`;
        return;
      }
      if (statusEl) statusEl.textContent = "연결 확인 중…";
      try {
        const canReason = catalog.supportsReasoning(draft.kind, draft.model, discoveredByProvider);
        const res = await withDraftNetworkPrefs(draft, () =>
          invokeIpc(
            "run_smart_assistant",
            JSON.stringify({
              action: "copilot_test_provider",
              provider: {
                kind: draft.kind,
                baseUrl: draft.baseUrl,
                model: draft.model,
                apiKey: draft.apiKey,
                reasoningEffort: canReason ? draft.reasoningEffort : "",
                allowLanLocal: draft.allowLanLocal,
              },
            })
          )
        );
        if (statusEl) statusEl.textContent = String(res?.message || "연결 확인 완료");
      } catch (err) {
        if (statusEl) statusEl.textContent = String(err?.message || "연결 확인 실패");
      }
    }

    async function commitDialog() {
      const statusEl = byId("copilot-model-status");
      const draft = readDraftProvider();
      const urlErr = validateDraftEndpoint(draft);
      if (urlErr) {
        if (statusEl) statusEl.textContent = urlErr;
        return;
      }
      if (draft.prov.requiresKey && !draft.apiKey) {
        if (statusEl) statusEl.textContent = `${draft.prov.label} API 키를 입력해 주세요.`;
        return;
      }

      let chosenModel = draft.model;
      let discovered = catalog.discoveredModelsFor(draft.kind, discoveredByProvider);
      if (!isEnterpriseLocked() && (discovered.length === 0 || draft.typedKey)) {
        if (statusEl && !chosenModel) statusEl.textContent = "제공자 API에서 사용 가능한 모델을 불러오는 중…";
        try {
          const liveList = await withDraftNetworkPrefs(draft, () =>
            discoverModelsLive(draft.kind, draft.baseUrl, draft.apiKey, Boolean(chosenModel), draft.allowLanLocal)
          );
          if (liveList.length > 0) discovered = liveList;
        } catch (err) {
          if (!chosenModel) {
            if (statusEl) {
              statusEl.textContent = `${String(err?.message || "모델 목록 조회 실패")} (모델 ID를 직접 입력하거나 API 키를 확인해 주세요.)`;
            }
            return;
          }
        }
      }

      if (!chosenModel && discovered.length > 0) {
        chosenModel = discovered[0].id;
      }
      if (!chosenModel) {
        if (statusEl) statusEl.textContent = "사용 가능한 모델을 조회할 수 없습니다. 모델 ID를 직접 입력해 주세요.";
        return;
      }

      providerKind = draft.kind;
      providerBaseUrl = draft.baseUrl;
      providerModel = chosenModel;
      reasoningEffort = draft.reasoningEffort;
      allowLanLocal = draft.allowLanLocal;
      useSystemProxy = draft.useSystemProxy;

      urlsByProvider.set(draft.kind, providerBaseUrl);
      modelsByProvider.set(draft.kind, providerModel);
      const patch = {
        activeProvider: providerKind,
        activeModel: providerModel,
        reasoningEffort,
        allowLanLocal,
        useSystemProxy,
        urlsByProvider: { [draft.kind]: providerBaseUrl },
        modelsByProvider: { [draft.kind]: providerModel },
      };
      const applyModeSel = byId("copilot-apply-mode");
      if (applyModeSel) {
        const nextInstant = applyModeSel.value !== "playback";
        patch.instantApply = nextInstant;
        void prefsStore?.setInstantApply?.(nextInstant);
      }
      if (draft.typedKey) {
        keysByProvider.set(draft.kind, draft.typedKey);
        keyUrlsByProvider.set(draft.kind, draft.baseUrl);
        patch.keyUpdates = { [draft.kind]: { apiKey: draft.typedKey, baseUrl: draft.baseUrl } };
      } else if (!draft.apiKey) {
        // The address changed and no new key came with it: the saved key is dropped, never sent to the new address.
        keysByProvider.delete(draft.kind);
        keyUrlsByProvider.delete(draft.kind);
        patch.keyUpdates = { [draft.kind]: { apiKey: null } };
      }
      keychainUi?.applyToPatch(patch);
      instructions?.commitDialog?.();

      const res = await persistSharedPatch(patch);
      const outcome = keychainUi?.handleCommitResult?.(res, statusEl) || { keepOpen: false };
      if (outcome.keepOpen) {
        syncModelButton();
        onChanged?.();
        return;
      }
      closeDialog();
      syncModelButton();
      onChanged?.();
    }

    function bindMenuKeyboard() {
      const menu = byId("copilot-model-menu");
      const groupEl = byId("copilot-model-menu-group");
      const trigger = byId("btn-copilot-model");
      if (!menu || !groupEl || !trigger) return;

      trigger.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault?.();
          if (!isMenuOpen) toggleMenu(true);
          else groupEl.querySelector("button:not([disabled])")?.focus?.();
        } else if (ev.key === "Escape" && isMenuOpen) {
          ev.preventDefault?.();
          closeMenu(true);
        }
      });

      groupEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeMenu(true);
          return;
        }
        if (ev.key === "Tab") {
          closeMenu(false);
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
        const items = Array.from(groupEl.querySelectorAll("button")).filter((b) => !b.disabled);
        if (items.length === 0) return;
        const cur = items.indexOf(document.activeElement);
        let next = 0;
        if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = items.length - 1;
        else if (cur < 0) next = ev.key === "ArrowUp" ? items.length - 1 : 0;
        else next = (cur + (ev.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        ev.preventDefault?.();
        items[next]?.focus?.();
      });

      document.addEventListener("mousedown", (ev) => {
        if (!isMenuOpen) return;
        if (menu.contains?.(ev.target) || trigger.contains?.(ev.target)) return;
        closeMenu(false);
      });
    }

    async function clearStoredKeyForDialogKind() {
      const kind = byId("copilot-provider-kind")?.value || "openai";
      keysByProvider.delete(kind);
      keyUrlsByProvider.delete(kind);
      clearKeyField();
      syncDialogInputs(false);
      const statusEl = byId("copilot-model-status");
      if (statusEl) statusEl.textContent = "API 키를 삭제했습니다.";
      syncModelButton();
      onChanged?.();
      const res = await persistSharedPatch({ keyUpdates: { [kind]: { apiKey: null } } });
      keychainUi?.handleDeleteResult?.(res, statusEl, "API 키를 삭제했습니다.");
    }

    function bind() {
      byId("btn-copilot-settings")?.addEventListener("click", () => openDialog());
      byId("btn-copilot-model")?.addEventListener("click", (ev) => {
        toggleMenu(ev?.detail === 0);
      });

      const bindModelDialog = () => {
        const markDialogDirty = () => {
          if (!suppressingDialogDirty) dialogDirty = true;
        };
        const dlg = byId("copilot-model-dialog");
        byId("copilot-provider-kind")?.addEventListener("change", () => {
          markDialogDirty();
          syncDialogInputs(true);
        });
        instructions?.bind?.({ markDirty: markDialogDirty });
        byId("copilot-provider-url")?.addEventListener("input", markDialogDirty);
        byId("copilot-provider-key")?.addEventListener("input", markDialogDirty);
        byId("copilot-reasoning-effort")?.addEventListener("change", markDialogDirty);
        byId("copilot-system-proxy-toggle")?.addEventListener("change", markDialogDirty);
        byId("copilot-lan-local-toggle")?.addEventListener("change", markDialogDirty);
        byId("copilot-apply-mode")?.addEventListener("change", markDialogDirty);
        byId("copilot-provider-preset")?.addEventListener("change", (ev) => {
          markDialogDirty();
          const kind = byId("copilot-provider-kind")?.value || "openai";
          const val = ev?.target?.value || byId("copilot-provider-preset")?.value || "";
          const modelInput = byId("copilot-provider-model");
          if (!modelInput) return;
          if (val && val !== CUSTOM_MODEL_SENTINEL) {
            modelInput.value = val;
            withSuppressedDirty(() => syncDialogEffortState(kind, val));
          } else if (val === CUSTOM_MODEL_SENTINEL) {
            modelInput.focus?.();
          }
        });
        byId("copilot-provider-model")?.addEventListener("input", () => {
          markDialogDirty();
          withSuppressedDirty(() => {
            const kind = byId("copilot-provider-kind")?.value || "openai";
            const presetSelect = byId("copilot-provider-preset");
            const modelVal = String(byId("copilot-provider-model")?.value || "").trim();
            syncDialogEffortState(kind, modelVal);
            if (!presetSelect) return;
            const list = catalog.discoveredModelsFor(kind, discoveredByProvider);
            const nextPreset = list.some((m) => m.id === modelVal) ? modelVal : CUSTOM_MODEL_SENTINEL;
            if (presetSelect.value !== nextPreset) {
              presetSelect.value = nextPreset;
              dispatchChange(presetSelect);
            }
          });
        });
        byId("btn-copilot-fetch-models")?.addEventListener("click", () => void fetchProviderModels());
        byId("btn-copilot-test-provider")?.addEventListener("click", () => void testProviderConnection());
        byId("btn-copilot-clear-key")?.addEventListener("click", () => clearStoredKeyForDialogKind());
        byId("btn-copilot-model-ok")?.addEventListener("click", () => void commitDialog());
        dlg?.querySelectorAll("[data-dialog-close]").forEach((btn) => {
          btn.addEventListener("click", () => closeDialog());
        });
        dlg?.addEventListener("cancel", (ev) => {
          ev.preventDefault?.();
          closeDialog();
        });
        dlg?.addEventListener("close", () => {
          dialogDirty = false;
          dialogOverrideKind = "";
          clearKeyField();
          restoreDialogFocus();
        });
        keychainUi?.bind?.();
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("copilot-model-dialog", bindModelDialog, document);
      else bindModelDialog();
      bindMenuKeyboard();
      host.addEventListener?.("focus", () => { void syncSharedState(); });
      void syncSharedState();
    }

    return {
      bind,
      syncSharedState,
      isConfigured,
      openDialog,
      syncModelButton,
      currentProviderPayload,
      currentInstructions: () => instructions?.current?.() || "",
      currentStylePreset: () => instructions?.getState?.()?.preset || "default",
      supportsVision: (kind = providerKind, model = providerModel) => Boolean(catalog.supportsVision?.(kind, model, discoveredByProvider)),
      setFastModel,
      getFastModel,
      getFastProviderPayload,
      getContextWindow: () => catalog.getModelContextWindow(providerKind, providerModel, discoveredByProvider),
      getEnterprisePolicy: () => enterprisePolicy,
      isSystemProxyDetected: () => systemProxyDetected,
      closeMenu,
      repositionMenu: () => {
        if (isMenuOpen) positionMenu();
      },
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_MODEL_UI__ = createCopilotModelUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
