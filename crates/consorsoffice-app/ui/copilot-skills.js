// 참조 구현: All-Hands-AI/OpenHands (MIT License, Copyright (c) All Hands AI),
// KnowledgeMicroagent 키워드 트리거 동적 지침 주입 패턴.
//
// 문서 모듈 및 사용자 질문 키워드가 일치할 때만 한국어 오피스 하우스 스타일 스킬을 주입한다.
// 관련 없는 요청에서는 추가 토큰 0바이트를 유지하며, 사용자 정의 스킬은 copilot_shared / localStorage로 동기화한다.

(function (host) {
  "use strict";

  const STORAGE_KEY = "consorsoffice.copilot.skills.v1";
  const MAX_CUSTOM_SKILLS = 16;
  const MAX_SKILL_PROMPT_BYTES = 2048;
  const MAX_MERGED_SKILLS_BYTES = 3072;
  const MAX_TRIGGERS_PER_SKILL = 16;

  const BUILTIN_SKILLS = Object.freeze([
    Object.freeze({
      id: "official-doc",
      name: "공문서 기안",
      modules: Object.freeze(["DOC", "HWP"]),
      triggers: Object.freeze(["공문서", "기안", "기안문", "시행문", "협조전", "결재", "붙임", "끝."]),
      prompt: "[하우스 스타일: 공문서 기안] 행정 효율 규정에 따라 두문·본문(1. 가. 1) 가) 항목 번호)·붙임·끝. 표기를 준수하고 간결한 개조식 평서문으로 작성한다.",
    }),
    Object.freeze({
      id: "financial-summary",
      name: "결산표·집계표",
      modules: Object.freeze(["SHEET"]),
      triggers: Object.freeze(["결산", "결산표", "집계표", "정산", "예산안", "손익", "대차대조표", "전년대비"]),
      prompt: "[하우스 스타일: 결산표·집계표] 합계·증감률은 상수 대신 SUM/SUMIFS/IFERROR 수식으로 작성하고 천 단위 쉼표(#,##0)와 백분율(0.0%) 표시 형식을 적용한다.",
    }),
    Object.freeze({
      id: "hwp-multipage-table",
      name: "HWP 다중 페이지 표",
      modules: Object.freeze(["HWP"]),
      triggers: Object.freeze(["다중 페이지", "여러 쪽", "제목 행 반복", "글자처럼 취급", "쪽 나눔", "대형 표"]),
      prompt: "[하우스 스타일: HWP 다중 페이지 표] 15행 이상 다중 쪽 표는 글자처럼 취급을 해제(inline=false)하고 제목 행 반복(headerRow=true)과 쪽 경계 셀 나누기(preserveLayout=true)를 유지한다.",
    }),
    Object.freeze({
      id: "minutes-report",
      name: "회의록·보고서",
      modules: Object.freeze(["DOC", "HWP", "SLIDE"]),
      triggers: Object.freeze(["회의록", "결과보고서", "보고서", "안건", "의결", "결정사항", "후속 조치"]),
      prompt: "[하우스 스타일: 회의록·보고서] 일시·장소·참석자·안건·결정사항·담당자 및 기한(후속 조치)을 구조화해 누락 없이 정리한다.",
    }),
  ]);

  function utf8Len(text) {
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.utf8ByteLength;
    if (typeof fn === "function") return fn(String(text ?? ""));
    return String(text ?? "").length * 3;
  }

  function clipUtf8(text, maxBytes) {
    const str = String(text ?? "");
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(str, maxBytes);
    return str.length * 3 <= maxBytes ? str : str.slice(0, Math.max(0, Math.floor(maxBytes / 3)));
  }

  function sanitizeSkill(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (Object.hasOwn(raw, "apiKey") || Object.hasOwn(raw, "token") || Object.hasOwn(raw, "keysByProvider")) return null;
    const id = String(raw.id || "").trim().slice(0, 64);
    const name = String(raw.name || id).trim().slice(0, 64);
    const prompt = clipUtf8(String(raw.prompt || "").replace(/\s+/g, " ").trim(), MAX_SKILL_PROMPT_BYTES);
    if (!id || !prompt) return null;
    const modules = Array.isArray(raw.modules) && raw.modules.length > 0
      ? raw.modules.map((m) => String(m || "").trim().toUpperCase()).filter(Boolean).slice(0, 8)
      : ["*"];
    const triggers = Array.isArray(raw.triggers)
      ? raw.triggers.map((t) => String(t || "").trim()).filter(Boolean).slice(0, MAX_TRIGGERS_PER_SKILL)
      : [];
    if (triggers.length === 0) return null;
    return { id, name, modules, triggers, prompt };
  }

  function sanitizeCustomSkillList(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
      if (out.length >= MAX_CUSTOM_SKILLS) break;
      const clean = sanitizeSkill(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push(clean);
    }
    return out;
  }

  function resolveSkillsPrompt({ module: mod, prompt = "", title = "", customSkills = [] } = {}) {
    const activeMod = String(mod || "").trim().toUpperCase();
    const haystack = `${String(prompt || "")} ${String(title || "")}`.toLowerCase();
    if (!haystack.trim()) return { matched: [], prompt: "" };

    const pool = [...BUILTIN_SKILLS, ...sanitizeCustomSkillList(customSkills)];
    const matched = [];
    const seenIds = new Set();
    for (const skill of pool) {
      if (seenIds.has(skill.id)) continue;
      const modAllowed = skill.modules.includes("*") || (activeMod && skill.modules.includes(activeMod));
      if (!modAllowed) continue;
      const hit = skill.triggers.some((kw) => kw && haystack.includes(String(kw).toLowerCase()));
      if (!hit) continue;
      seenIds.add(skill.id);
      matched.push(skill);
    }
    if (matched.length === 0) return { matched: [], prompt: "" };
    const merged = matched.map((s) => s.prompt).join("\n");
    return {
      matched,
      prompt: clipUtf8(merged, MAX_MERGED_SKILLS_BYTES),
    };
  }

  function createCopilotSkillsStore({ getStorage, getBridge } = {}) {
    const readStorage = () => {
      try {
        return typeof getStorage === "function" ? getStorage() : host.localStorage || null;
      } catch {
        return null;
      }
    };
    const readBridge = () => (typeof getBridge === "function" ? getBridge() : host.__CONSORSOFFICE_DESKTOP_BRIDGE__);

    let customSkills = [];

    function loadLocal() {
      const storage = readStorage();
      if (!storage || typeof storage.getItem !== "function") return [];
      try {
        const raw = storage.getItem(STORAGE_KEY);
        if (typeof raw !== "string" || !raw || utf8Len(raw) > 48 * 1024) return [];
        const parsed = JSON.parse(raw);
        return sanitizeCustomSkillList(Array.isArray(parsed) ? parsed : parsed?.skills);
      } catch {
        return [];
      }
    }

    customSkills = loadLocal();

    async function syncFromShared() {
      const bridge = readBridge();
      if (bridge?.isAvailable?.() && typeof bridge?.copilotShared?.get === "function") {
        try {
          const snap = await bridge.copilotShared.get();
          if (Array.isArray(snap?.customSkills)) {
            customSkills = sanitizeCustomSkillList(snap.customSkills);
            return [...customSkills];
          }
        } catch {
          // 폴백으로 로컬 캐시를 유지한다.
        }
      }
      customSkills = loadLocal();
      return [...customSkills];
    }

    function saveCustomSkills(nextList) {
      customSkills = sanitizeCustomSkillList(nextList);
      const storage = readStorage();
      try {
        storage?.setItem?.(STORAGE_KEY, JSON.stringify({ version: 1, skills: customSkills }));
      } catch {
        // 저장소 한도 초과는 무시하고 메모리 상태를 유지한다.
      }
      const bridge = readBridge();
      if (bridge?.isAvailable?.() && typeof bridge?.copilotShared?.set === "function") {
        try {
          void Promise.resolve(bridge.copilotShared.set({ customSkills })).catch(() => {});
        } catch {
          // 비지원 필드는 무시한다.
        }
      }
      return [...customSkills];
    }

    function resolveForTurn({ module: mod, prompt = "", title = "" } = {}) {
      return resolveSkillsPrompt({ module: mod, prompt, title, customSkills });
    }

    return {
      STORAGE_KEY,
      listBuiltin: () => [...BUILTIN_SKILLS],
      listCustom: () => [...customSkills],
      syncFromShared,
      saveCustomSkills,
      resolveForTurn,
    };
  }

  host.__CONSORSOFFICE_COPILOT_SKILLS__ = Object.freeze({
    STORAGE_KEY,
    MAX_CUSTOM_SKILLS,
    MAX_SKILL_PROMPT_BYTES,
    MAX_MERGED_SKILLS_BYTES,
    BUILTIN_SKILLS,
    sanitizeSkill,
    resolveSkillsPrompt,
    createCopilotSkillsStore,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
