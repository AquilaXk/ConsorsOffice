// ConsorsOffice 코파일럿 사용자 지정 지시문·문체 프리셋 저장소 (PD-572).
// 모델 설정 대화상자의 문체 선택과 사용자 지정 지시문을 브라우저 저장소에 보관하고 요청의 instructions로 보낸다.

(function (host) {
  "use strict";

  const STORAGE_KEY = "consorsoffice.copilot.instructions.v1";
  const MAX_CUSTOM_CHARS = 500;
  const MAX_INSTRUCTIONS_BYTES = 2048;

  const PRESETS = Object.freeze([
    Object.freeze({ id: "default", label: "기본", prompt: "" }),
    Object.freeze({ id: "concise", label: "간결", prompt: "간결하게 핵심만 답하세요." }),
    Object.freeze({ id: "formal", label: "격식", prompt: "격식 있고 정중한 문체로 답하세요." }),
    Object.freeze({ id: "friendly", label: "친근", prompt: "친근하고 자연스러운 문체로 답하세요." }),
    Object.freeze({
      id: "official_outline",
      label: "공문서(개조식)",
      prompt: "한국 행정 공문서 개조식(□, ○, -, · 계층 기호와 명사형 종결)으로 간결하고 명확하게 작성하세요.",
    }),
    Object.freeze({
      id: "draft_doc",
      label: "기안문",
      prompt: "한국 행정 기안문 형식(제목, 추진 배경, 주요 내용, 붙임 및 끝 표기)에 맞춰 격식 있게 작성하세요.",
    }),
    Object.freeze({
      id: "press_release",
      label: "보도자료",
      prompt: "언론 배포용 보도자료 형식(표제, 부제, 리드 문단, 세부 내용, 붙임)으로 객관적이고 명확하게 작성하세요.",
    }),
  ]);
  const PRESET_IDS = new Set(PRESETS.map((p) => p.id));

  function normalizePreset(raw) {
    const id = String(raw ?? "").trim();
    return PRESET_IDS.has(id) ? id : "default";
  }

  function normalizeCustom(raw) {
    const text = String(raw ?? "").replace(/\s+/g, " ").trim();
    return text.length > MAX_CUSTOM_CHARS ? text.slice(0, MAX_CUSTOM_CHARS) : text;
  }

  function clipBytes(text, maxBytes) {
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(String(text ?? ""), maxBytes);
    return String(text ?? "");
  }

  function resolveInstructions({ preset, custom } = {}) {
    const presetId = normalizePreset(preset);
    const presetPrompt = PRESETS.find((p) => p.id === presetId)?.prompt || "";
    const customText = normalizeCustom(custom);
    const merged = [presetPrompt, customText].filter(Boolean).join(" ");
    return clipBytes(merged, MAX_INSTRUCTIONS_BYTES);
  }

  function createCopilotInstructions({ document } = {}) {
    const byId = (id) => document?.getElementById?.(id);
    const readStorage = () => {
      try {
        if (typeof host.localStorage?.getItem === "function") return host.localStorage;
        return document?.defaultView?.localStorage || null;
      } catch {
        return null;
      }
    };
    const storage = readStorage();

    let state = { preset: "default", custom: "" };
    try {
      const raw = storage?.getItem?.(STORAGE_KEY);
      if (typeof raw === "string" && raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          state = {
            preset: normalizePreset(parsed.preset),
            custom: normalizeCustom(parsed.custom),
          };
        }
      }
    } catch {
      state = { preset: "default", custom: "" };
    }

    function persist(next) {
      state = { preset: normalizePreset(next.preset), custom: normalizeCustom(next.custom) };
      try {
        storage?.setItem?.(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // 저장소를 쓸 수 없으면 이 창에서만 유지한다.
      }
    }

    function readDialogFields() {
      const presetEl = byId("copilot-instruction-preset");
      const customEl = byId("copilot-custom-instruction");
      return {
        preset: normalizePreset(presetEl?.value),
        custom: normalizeCustom(customEl?.value),
      };
    }

    function ensurePresetOptions(presetEl) {
      if (!presetEl || typeof document?.createElement !== "function") return;
      const existing = new Set(Array.from(presetEl.children || []).map((opt) => String(opt?.value ?? "")));
      for (const preset of PRESETS) {
        if (existing.has(preset.id)) continue;
        const opt = document.createElement("option");
        opt.value = preset.id;
        opt.textContent = preset.label;
        presetEl.appendChild(opt);
      }
    }

    function syncDialog() {
      const presetEl = byId("copilot-instruction-preset");
      const customEl = byId("copilot-custom-instruction");
      if (presetEl) {
        ensurePresetOptions(presetEl);
        presetEl.value = state.preset;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(presetEl);
      }
      if (customEl) customEl.value = state.custom;
    }

    function commitDialog() {
      if (byId("copilot-custom-instruction")) persist(readDialogFields());
    }

    function bind({ markDirty } = {}) {
      const presetEl = byId("copilot-instruction-preset");
      const customEl = byId("copilot-custom-instruction");
      if (presetEl) ensurePresetOptions(presetEl);
      presetEl?.addEventListener?.("change", () => markDirty?.());
      customEl?.addEventListener?.("input", () => markDirty?.());
    }

    const skillsStore = host.__CONSORSOFFICE_COPILOT_SKILLS__?.createCopilotSkillsStore?.() || null;

    function resolveForTurn({ module: mod, prompt = "", title = "" } = {}) {
      const base = resolveInstructions(state);
      const skillRes = skillsStore?.resolveForTurn?.({ module: mod, prompt, title }) || { matched: [], prompt: "" };
      const merged = [base, skillRes.prompt].filter(Boolean).join("\n");
      return {
        instructions: clipBytes(merged, MAX_INSTRUCTIONS_BYTES + 2048),
        matchedSkills: skillRes.matched || [],
      };
    }

    return {
      syncDialog,
      commitDialog,
      bind,
      current: () => resolveInstructions(state),
      resolveForTurn,
      getSkillsStore: () => skillsStore,
      getState: () => ({ ...state }),
      setState: (next) => persist({ ...state, ...(next || {}) }),
    };
  }

  host.__CONSORSOFFICE_COPILOT_INSTRUCTIONS__ = Object.freeze({
    STORAGE_KEY,
    MAX_CUSTOM_CHARS,
    MAX_INSTRUCTIONS_BYTES,
    PRESETS,
    resolveInstructions,
    createCopilotInstructions,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
