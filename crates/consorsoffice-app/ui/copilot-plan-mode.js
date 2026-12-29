// 참조 구현: cline/cline (Apache-2.0) Plan/Act 도구셋 분리 및 체크포인트 롤백,
// anomalyco/opencode (MIT) 읽기 전용 plan 모드 격리, aaif-goose/goose (Apache-2.0) Recipe·서브에이전트 턴 상한 패턴.
//
// `plan` 모드(읽기 전용 분석 + 편집 가능한 단계 계획, 쓰기 연산 0건)와
// `act` 모드(단계별 체크포인트 실행 및 실패 시 롤백 + 격리 Recipe 호출)를 분리한다.

(function (host) {
  "use strict";

  const MODES = Object.freeze(["plan", "act"]);
  const MAX_PLAN_STEPS = 32;
  const MAX_RECIPES = 32;
  const MAX_RECIPE_TURNS = 25;

  const DEFAULT_BUILTIN_RECIPES = Object.freeze([
    Object.freeze({
      id: "official-doc-review",
      name: "공문서 규격 검토",
      description: "개조식 번호·붙임·끝 표기와 맞춤법을 읽기 전용으로 검토한다.",
      modules: Object.freeze(["DOC", "HWP"]),
      maxTurns: 3,
      readOnly: true,
    }),
    Object.freeze({
      id: "sheet-formula-audit",
      name: "시트 수식·오류 감사",
      description: "수식 오류와 참조 종속성을 추적해 보고한다.",
      modules: Object.freeze(["SHEET"]),
      maxTurns: 4,
      readOnly: true,
    }),
    Object.freeze({
      id: "slide-layout-check",
      name: "슬라이드 레이아웃 점검",
      description: "겹침·여백 이탈·글꼴 크기·대비를 점검한다.",
      modules: Object.freeze(["SLIDE"]),
      maxTurns: 3,
      readOnly: true,
    }),
  ]);

  function normalizeStep(raw, idx) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || `step-${idx + 1}`).trim().slice(0, 64);
    const title = String(raw.title || raw.label || "").trim().slice(0, 200);
    if (!id || !title) return null;
    return {
      id,
      title,
      target: String(raw.target || "").trim().slice(0, 128),
      opHints: Array.isArray(raw.opHints) ? raw.opHints.map((s) => String(s)).slice(0, 8) : [],
      status: ["pending", "running", "done", "failed", "rolled_back"].includes(String(raw.status))
        ? String(raw.status)
        : "pending",
      checkpointId: raw.checkpointId ? String(raw.checkpointId) : null,
    };
  }

  function parseStepsFromReply(replyText) {
    const lines = String(replyText || "").split(/\r?\n/);
    const steps = [];
    for (const line of lines) {
      if (steps.length >= MAX_PLAN_STEPS) break;
      const m = /^\s*(?:\d+[.)]|[-*])\s+(.+)$/.exec(line);
      if (!m) continue;
      const title = m[1].trim();
      if (title.length < 2) continue;
      steps.push(normalizeStep({ id: `step-${steps.length + 1}`, title }, steps.length));
    }
    return steps.filter(Boolean);
  }

  function normalizeRecipe(raw, idx) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || `recipe-${idx + 1}`).trim().slice(0, 64);
    const title = String(raw.title || raw.name || id).trim().slice(0, 160);
    if (!id || !title) return null;
    const turns = Number(raw.maxTurns);
    const maxTurns = Number.isInteger(turns) && turns >= 1
      ? Math.min(MAX_RECIPE_TURNS, turns)
      : 6;
    const rawModules = Array.isArray(raw.modules)
      ? raw.modules.map((m) => String(m).toUpperCase()).slice(0, 8)
      : (typeof raw.module === "string" && raw.module.trim()
        ? [raw.module.trim().toUpperCase() === "ALL" ? "*" : raw.module.trim().toUpperCase()]
        : ["*"]);
    const recipeMode = String(raw.mode || "").trim().toLowerCase();
    const readOnly = raw.readOnly !== undefined
      ? Boolean(raw.readOnly)
      : (recipeMode === "plan" || recipeMode === "");
    return {
      id,
      name: title,
      title,
      description: String(raw.description || "").trim().slice(0, 240),
      modules: rawModules,
      module: rawModules[0] === "*" ? "ALL" : rawModules[0],
      mode: recipeMode === "act" ? "act" : "plan",
      maxTurns,
      readOnly,
      ...(Array.isArray(raw.allowedTools) ? { allowedTools: raw.allowedTools.map((t) => String(t)).slice(0, 24) } : {}),
      ...(Array.isArray(raw.steps) ? { steps: raw.steps.slice(0, MAX_PLAN_STEPS).map((s, i) => normalizeStep(s, i)).filter(Boolean) } : {}),
    };
  }

  function createPlanModeController({ invokeIpc, onModeChanged, onPlanChanged } = {}) {
    let mode = "act";
    let currentPlan = null;
    let planSeq = 0;

    function getMode() {
      return mode;
    }

    function isReadOnly() {
      return mode === "plan";
    }

    function setMode(nextMode) {
      const clean = String(nextMode || "").trim().toLowerCase();
      if (!MODES.includes(clean)) return mode;
      if (mode !== clean) {
        mode = clean;
        onModeChanged?.(mode);
      }
      return mode;
    }

    function getPlan() {
      if (!currentPlan) return null;
      return {
        ...currentPlan,
        steps: currentPlan.steps.map((s) => ({ ...s, opHints: [...s.opHints] })),
      };
    }

    function setPlan(spec) {
      if (!spec || typeof spec !== "object") {
        currentPlan = null;
        onPlanChanged?.(null);
        return null;
      }
      planSeq += 1;
      const rawSteps = Array.isArray(spec.steps) ? spec.steps.slice(0, MAX_PLAN_STEPS) : [];
      const steps = rawSteps.map((s, i) => normalizeStep(s, i)).filter(Boolean);
      currentPlan = {
        id: String(spec.id || `plan-${planSeq}`),
        title: String(spec.title || "실행 계획").trim().slice(0, 160),
        status: steps.length > 0 ? "ready" : "idle",
        steps,
      };
      onPlanChanged?.(getPlan());
      return getPlan();
    }

    function createPlanFromReply(replyText, explicitSteps, title = "실행 계획") {
      const steps = Array.isArray(explicitSteps) && explicitSteps.length > 0
        ? explicitSteps
        : parseStepsFromReply(replyText);
      return setPlan({ title, steps });
    }

    function updateStep(stepId, patch = {}) {
      if (!currentPlan) return null;
      const target = currentPlan.steps.find((s) => s.id === stepId);
      if (!target) return null;
      if (typeof patch.title === "string" && patch.title.trim()) {
        target.title = patch.title.trim().slice(0, 200);
      }
      if (typeof patch.target === "string") {
        target.target = patch.target.trim().slice(0, 128);
      }
      if (Array.isArray(patch.opHints)) {
        target.opHints = patch.opHints.map((s) => String(s)).slice(0, 8);
      }
      onPlanChanged?.(getPlan());
      return { ...target };
    }

    function removeStep(stepId) {
      if (!currentPlan) return false;
      const before = currentPlan.steps.length;
      currentPlan.steps = currentPlan.steps.filter((s) => s.id !== stepId);
      if (currentPlan.steps.length === before) return false;
      onPlanChanged?.(getPlan());
      return true;
    }

    function reorderStep(fromIndex, toIndex) {
      if (!currentPlan) return false;
      const len = currentPlan.steps.length;
      if (
        !Number.isInteger(fromIndex) || !Number.isInteger(toIndex)
        || fromIndex < 0 || fromIndex >= len
        || toIndex < 0 || toIndex >= len
      ) {
        return false;
      }
      if (fromIndex === toIndex) return true;
      const [moved] = currentPlan.steps.splice(fromIndex, 1);
      currentPlan.steps.splice(toIndex, 0, moved);
      onPlanChanged?.(getPlan());
      return true;
    }

    function clearPlan() {
      currentPlan = null;
      onPlanChanged?.(null);
    }

    /**
     * `plan` 모드에서는 모델이 반환한 모든 쓰기 연산을 결정적으로 제거해 읽기 전용 불변식을 강제한다.
     */
    function enforceModeOnResponse(res) {
      if (!res || typeof res !== "object") return { operations: [], blockedWrites: 0 };
      if (mode !== "plan") {
        return { ...res, blockedWrites: 0 };
      }
      const ops = Array.isArray(res.operations) ? res.operations : [];
      return {
        ...res,
        operations: [],
        blockedWrites: ops.length,
      };
    }

    function requestOverlay() {
      if (mode === "plan") {
        return { mode: "plan", planMode: true, activeOps: [] };
      }
      return { planMode: false };
    }

    /**
     * `act` 모드에서 계획 단계를 순차 실행한다. 각 단계 직전에 체크포인트를 생성하고
     * 오류 발생 시 해당 단계 체크포인트로 롤백한 뒤 즉시 중단한다.
     */
    async function executePlan({ createCheckpoint, executeStep, rollbackToCheckpoint, isCancelled } = {}) {
      if (mode === "plan") {
        return { ok: false, error: "계획 모드에서는 쓰기 단계를 실행할 수 없습니다.", completedSteps: 0 };
      }
      if (!currentPlan || currentPlan.steps.length === 0) {
        return { ok: false, error: "실행할 계획 단계가 없습니다.", completedSteps: 0 };
      }
      if (typeof executeStep !== "function") {
        return { ok: false, error: "단계 실행기가 연결되지 않았습니다.", completedSteps: 0 };
      }

      currentPlan.status = "executing";
      onPlanChanged?.(getPlan());
      let completedSteps = 0;

      for (let i = 0; i < currentPlan.steps.length; i += 1) {
        const step = currentPlan.steps[i];
        if (isCancelled?.()) {
          currentPlan.status = "aborted";
          onPlanChanged?.(getPlan());
          return { ok: false, aborted: true, completedSteps, plan: getPlan() };
        }
        let cpId = null;
        if (typeof createCheckpoint === "function") {
          cpId = await createCheckpoint(step, i);
          step.checkpointId = cpId ? String(cpId) : null;
        }
        step.status = "running";
        onPlanChanged?.(getPlan());
        try {
          await executeStep(step, i, cpId);
          step.status = "done";
          completedSteps += 1;
          onPlanChanged?.(getPlan());
        } catch (err) {
          step.status = "failed";
          if (cpId && typeof rollbackToCheckpoint === "function") {
            await rollbackToCheckpoint(cpId, step, i);
            step.status = "rolled_back";
          }
          currentPlan.status = "aborted";
          onPlanChanged?.(getPlan());
          return {
            ok: false,
            failedStepId: step.id,
            checkpointId: cpId,
            error: String(err?.message || err || "계획 단계 실행 실패"),
            completedSteps,
            plan: getPlan(),
          };
        }
      }

      currentPlan.status = "done";
      onPlanChanged?.(getPlan());
      return { ok: true, completedSteps, plan: getPlan() };
    }

    async function listRecipes({ module: mod } = {}) {
      const targetMod = String(mod || "").trim().toUpperCase();
      let list = null;
      if (typeof invokeIpc === "function") {
        try {
          const raw = await invokeIpc("run_smart_assistant", JSON.stringify({
            action: "copilot_recipes_list",
            ...(targetMod ? { module: targetMod } : {}),
          }));
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (parsed && Array.isArray(parsed.recipes)) {
            list = parsed.recipes.slice(0, MAX_RECIPES).map(normalizeRecipe).filter(Boolean);
          }
        } catch {
          list = null;
        }
      }
      const resolved = list && list.length > 0 ? list : DEFAULT_BUILTIN_RECIPES.map((r) => ({ ...r, modules: [...r.modules] }));
      if (!targetMod) return resolved;
      return resolved.filter((r) => r.modules.includes("*") || r.modules.includes(targetMod));
    }

    return {
      getMode,
      isReadOnly,
      setMode,
      getPlan,
      setPlan,
      createPlanFromReply,
      updateStep,
      removeStep,
      reorderStep,
      clearPlan,
      enforceModeOnResponse,
      requestOverlay,
      executePlan,
      listRecipes,
    };
  }

  host.__CONSORSOFFICE_COPILOT_PLAN_MODE__ = Object.freeze({
    MODES,
    MAX_PLAN_STEPS,
    MAX_RECIPE_TURNS,
    DEFAULT_BUILTIN_RECIPES,
    parseStepsFromReply,
    createPlanModeController,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
