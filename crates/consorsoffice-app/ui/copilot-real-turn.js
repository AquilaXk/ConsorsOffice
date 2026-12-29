// 직접 썼다(PD-392): 한 턴(응답 하나의 연산들)을 실제 조작과 내부 경로로 나눠 적용하는 흐름이다. `copilot-actions.js`의 `applyOperationsAnimated`가 부른다.
//
// 연산을 순서대로 구간으로 가른다(`real.segment`): 화면 조작으로 할 수 있는 구간은 `copilot-real.js`가 하고, 나머지는 기존 연출(`copilot-perform.js`) 뒤 내부 경로로 적용한다.
// 화면 조작이 실패하거나 사용자가 손을 대면 하던 연산은 되돌려지고, 그 연산부터 끝까지는 연출 없이 내부 경로로 적용한다(최종 결과는 내부 경로만 썼을 때와 같다).
// 중지 단추는 하던 연산을 되돌리고 거기서 끝낸다. 새 대화(버리기)는 턴 전체를 처음 스냅숏으로 되돌린다.
// 되돌리기: 턴이 시작될 때 뜬 스냅숏이 한 단계다. 구간 안에서 앱의 처리기가 남기는 기록은 역사 묶음이 삼키고(`beginHistoryGroup`), 끝에서 한 번 남긴다.

(function (host) {
  "use strict";

  function createRealTurn(deps) {
    const { real, performer, applyOperations, restoreSnapshot, rollbackSheetStep, rollbackDocDelta, beginGroup, endGroup, commit, afterReal, setActiveRun, endRun, createCursor, onPresenceCursor, win, isInstantApply, isEmbedHwp } = deps;

    async function apply(mod, mode, operations, turnId, segments, beforeSnap, options = {}) {
      const pendingSheetStep = options?.pendingSheetStep || null;
      const docDeltaIndices = options?.docDeltaIndices || null;
      const beforeDocBlocks = options?.beforeDocBlocks || null;
      const isHwpEmbedTurn = () => mod === "HWP" && Boolean(isEmbedHwp?.());
      const instant = options?.instantApply !== undefined
        ? Boolean(options.instantApply)
        : Boolean(isInstantApply?.());
      if (instant) {
        let applied = false;
        let instantHwpUndoSteps = 0;
        const locations = [];
        beginGroup();
        try {
          const res = await applyOperations(mod, mode, operations, turnId, { beforeSnap, noCommit: true });
          locations.push(...(res?.locations || []));
          applied = Boolean(res?.applied);
          instantHwpUndoSteps = Math.max(1, Number(res?.undoSteps) || 1);
        } catch (error) {
          endGroup();
          endRun();
          throw error;
        }
        endGroup();
        try {
          if (applied) {
            const commitMeta = {
              ...(pendingSheetStep ? { pendingSheetStep } : {}),
              ...(docDeltaIndices && beforeDocBlocks ? { docDeltaIndices, beforeDocBlocks } : {}),
              hwpUndoSteps: isHwpEmbedTurn() ? instantHwpUndoSteps : 0,
            };
            commit(beforeSnap, turnId, mod, locations, commitMeta);
          }
          return { applied, locations, interrupted: false, instant: true };
        } finally {
          endRun();
        }
      }
      const state = { stopped: false, discarded: false };
      let current = null;
      let applied = false;
      let interrupted = false;
      let handed = false;
      let skippedExit = false;
      let hwpUndoSteps = 0;
      const locations = [];
      // 한 턴 안의 실제 구간과 연출 구간이 같은 커서 인스턴스와 위치를 이어 쓴다.
      const cursor = typeof createCursor === "function" ? createCursor() : null;
      let cursorStarted = false;
      let cursorCleaned = false;
      const runOptions = () => ({
        ...(cursor ? { cursor, resume: cursorStarted } : {}),
        ...(typeof options?.canAutoScroll === "function" ? { canAutoScroll: options.canAutoScroll } : {}),
      });
      const finishCursor = async (animateExit) => {
        if (!cursor || cursorCleaned) return;
        cursorCleaned = true;
        try {
          if (cursorStarted && animateExit && typeof cursor.exit === "function") {
            const reducedMotion = Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
            await cursor.exit({ reducedMotion });
          }
        } finally {
          if (cursorStarted) onPresenceCursor?.(null);
          cursor.hide?.();
          cursor.destroy?.();
        }
      };
      let playbackPaused = false;
      setActiveRun({
        stop() {
          state.stopped = true;
          current?.stop();
          cursor?.interrupt?.();
        },
        discard() {
          state.discarded = true;
          current?.discard();
          cursor?.interrupt?.();
        },
        pause() {
          playbackPaused = true;
          current?.pause?.();
        },
        resume() {
          playbackPaused = false;
          current?.resume?.();
        },
        isPaused() {
          return Boolean(playbackPaused || current?.isPaused?.());
        },
        skip() {
          playbackPaused = false;
          current?.skip?.();
        },
      });
      const internal = async (ops) => {
        const res = await applyOperations(mod, mode, ops, turnId, { beforeSnap, noCommit: true });
        locations.push(...res.locations);
        applied = applied || res.applied;
        if (res.applied && isHwpEmbedTurn()) hwpUndoSteps += Math.max(1, Number(res.undoSteps) || 1);
      };
      beginGroup();
      try {
        for (let i = 0; i < segments.length && !state.stopped && !state.discarded; i += 1) {
          const { real: byHand, ops } = segments[i];
          if (byHand) {
            current = real.run(mod, ops, runOptions());
            cursorStarted = cursorStarted || Boolean(cursor);
            const res = await current.done;
            current = null;
            if (res.aborted || res.failure) skippedExit = true;
            locations.push(...res.locations);
            applied = applied || res.completed > 0;
            handed = handed || res.completed > 0;
            if (isHwpEmbedTurn() && res.completed > 0) hwpUndoSteps += res.completed;
            if (res.aborted === "stop") interrupted = true;
            if (res.aborted === "discard") state.discarded = true;
            if (res.aborted === "discard" || res.aborted === "stop") break;
            // 실패하거나 손을 댄 연산부터 끝까지는 내부 경로로 적용한다.
            if (res.rest.length > 0) {
              await internal([...res.rest, ...segments.slice(i + 1).flatMap((segment) => segment.ops)]);
              break;
            }
          } else {
            current = performer.perform(mod, ops, runOptions());
            if (current.active !== false) cursorStarted = cursorStarted || Boolean(cursor);
            const res = await current.done;
            current = null;
            if (res.interrupted || res.discarded) skippedExit = true;
            if (res.discarded) state.discarded = true;
            else if (res.operations.length > 0) await internal(res.operations);
            if (res.interrupted) interrupted = true;
            if (res.interrupted || res.discarded) break;
          }
        }
        if (state.stopped) interrupted = true;
        if (handed) afterReal(mod);
      } catch (error) {
        try {
          await finishCursor(false);
        } catch { /* 원래 오류를 남긴다 */ }
        endGroup();
        endRun();
        throw error;
      }
      let cleanupError = null;
      try {
        await finishCursor(!state.stopped && !state.discarded && !skippedExit);
      } catch (error) {
        cleanupError = error;
      }
      endGroup();
      if (cleanupError) {
        endRun();
        throw cleanupError;
      }
      try {
        if (state.discarded && applied) {
          if (pendingSheetStep && !beforeSnap && typeof rollbackSheetStep === "function") {
            await rollbackSheetStep(pendingSheetStep, turnId);
          } else if (beforeDocBlocks && !beforeSnap && typeof rollbackDocDelta === "function") {
            rollbackDocDelta(beforeDocBlocks);
          } else if (beforeSnap) {
            await restoreSnapshot(beforeSnap, undefined, { keepProtections: true, source: "internal-rollback" });
          }
          return { applied: false, locations: [], interrupted: true, discarded: true };
        }
        if (state.discarded) return { applied: false, locations: [], interrupted: true, discarded: true };
        if (applied) {
          const commitMeta = {
            ...(pendingSheetStep ? { pendingSheetStep } : {}),
            ...(docDeltaIndices && beforeDocBlocks ? { docDeltaIndices, beforeDocBlocks } : {}),
            hwpUndoSteps: isHwpEmbedTurn() ? Math.max(1, hwpUndoSteps) : 0,
          };
          commit(beforeSnap, turnId, mod, locations, commitMeta);
        }
        return { applied, locations, interrupted };
      } finally {
        endRun();
      }
    }

    return { apply };
  }

  // 모듈별 계획 표(`copilot-real-*.js`)가 있는 모듈: [전역 이름, 만드는 함수].
  const PLAN_PARTS = {
    DOC: ["__CONSORSOFFICE_COPILOT_REAL_DOC__", "createDocPlanner"],
    SHEET: ["__CONSORSOFFICE_COPILOT_REAL_SHEET__", "createSheetPlanner"],
    BASE: ["__CONSORSOFFICE_COPILOT_REAL_EXT__", "createBasePlanner"],
    BOARD: ["__CONSORSOFFICE_COPILOT_REAL_EXT__", "createBoardPlanner"],
    SLIDE: ["__CONSORSOFFICE_COPILOT_REAL_SLIDE__", "createSlidePlanner"],
  };

  const HWP_REAL_KINDS = new Set([
    "doc.replace_span", "doc.replace_paragraphs", "doc.append", "doc.insert_below",
    "doc.format_span", "doc.format_paragraph", "doc.table",
    "doc.table_patch_rows", "doc.suggest_redline", "doc.add_comment", "hwp.fill_template_fields",
  ]);
  const MAX_HWP_REAL_STEPS = 12;

  /** 내장 HWP 편집기(iframe) 실제 조작 계획기 (PD-432): 문단 좌표를 조회해 포인터를 옮기고 embed 브리지로 실행한다. */
  function createEmbedHwpPlanner({ hwpApi, applyHwpOperations }) {
    const opKind = (op) => String(op?.op || op?.type || op?.kind || "").trim();
    const firstIndexOf = (op, kind) => {
      if (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph" || kind === "doc.table" || kind === "doc.table_patch_rows") {
        return Number.isInteger(Number(op?.index)) ? Number(op.index) : 0;
      }
      if (kind === "doc.suggest_redline" || kind === "doc.add_comment") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        return Number.isInteger(idx) && idx >= 0 ? idx : 0;
      }
      if (kind === "hwp.fill_template_fields") return 0;
      if (kind === "doc.append") return "end";
      if (kind === "doc.insert_below" && Array.isArray(op.inserts) && op.inserts.length > 0) return Number(op.inserts[0]?.after) || 0;
      if (kind === "doc.replace_paragraphs") {
        if (Array.isArray(op.replacements) && op.replacements.length > 0) return Number(op.replacements[0]?.index) || 0;
        return Number.isInteger(op.startIndex) ? op.startIndex : 0;
      }
      return 0;
    };
    return {
      supports(op) {
        if (!hwpApi || typeof applyHwpOperations !== "function") return 0;
        const kind = opKind(op);
        if (!HWP_REAL_KINDS.has(kind)) return 0;
        const count = Array.isArray(op.replacements) ? op.replacements.length : Array.isArray(op.inserts) ? op.inserts.length : 1;
        return count > 0 && count <= MAX_HWP_REAL_STEPS ? count : 0;
      },
      plan(op) {
        const kind = opKind(op);
        if (!HWP_REAL_KINDS.has(kind)) return null;
        const index = firstIndexOf(op, kind);
        const label = index === "end" ? "HWP 문서 끝" : `문단 ${Number(index) + 1}`;
        const typingQueue = [];
        const isStructuralItem = (raw) => {
          const fn = host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.isDocItemStructural;
          if (typeof fn === "function") return Boolean(fn(raw));
          if (typeof raw === "string") return /^<(?:table|ul|ol|h[1-6]|blockquote)\b/i.test(raw.trim());
          return Boolean(raw && typeof raw === "object" && (raw.table || raw.list || Array.isArray(raw.rows) || Array.isArray(raw.items) || (Number.isInteger(raw.heading) && raw.heading > 0)));
        };
        let stepStructural = kind === "doc.table" || kind === "doc.table_patch_rows";
        if (typeof hwpApi.previewText === "function" && typeof hwpApi.paragraphInfo === "function") {
          // rhwp WASM replaceText uses Rust char (Unicode scalar value) offsets, not UTF-16 code units.
          const cpLen = (s) => Array.from(String(s ?? "")).length;
          const stripTags = (s) => String(s ?? "")
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<\/?(?:strong|b|em|i|u|s|del|strike|mark|span|font|a|sub|sup|h[1-6]|br)\b[^>]*>/gi, "");
          const plainLine = (item) => {
            if (typeof item === "string") return stripTags(item).replace(/\r?\n/g, " ").trim();
            if (item && typeof item === "object") {
              if (Array.isArray(item.items)) return item.items.map((x) => stripTags(String(x?.text ?? x ?? ""))).join(" / ").replace(/\r?\n/g, " ").trim();
              return stripTags(String(item.text ?? item.content ?? "")).replace(/\r?\n/g, " ").trim();
            }
            return "";
          };
          if (kind === "doc.replace_span" && index !== "end") {
            const info = hwpApi.paragraphInfo(Number(index));
            if (info) {
              const search = String(op.search ?? "");
              const replaceRaw = String(op.replace ?? "");
              const replace = plainLine(replaceRaw);
              const firstAt = search ? info.text.indexOf(search) : -1;
              if (firstAt !== -1 && info.text.indexOf(search, firstAt + 1) === -1 && !/<br\s*\/?>|\r?\n/i.test(replaceRaw)) {
                typingQueue.push({
                  index: info.index,
                  charOffset: cpLen(info.text.slice(0, firstAt)),
                  deleteCount: cpLen(search),
                  originalSlice: search,
                  text: replace,
                  structural: false,
                  expectedDocumentGeneration: info.generation,
                });
              }
            }
          } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
            const seen = new Set();
            for (const rep of op.replacements.slice(0, MAX_HWP_REAL_STEPS)) {
              const repIdx = Number(rep?.index);
              if (!Number.isInteger(repIdx) || repIdx < 0 || seen.has(repIdx)) continue;
              seen.add(repIdx);
              const info = hwpApi.paragraphInfo(repIdx);
              const nextText = plainLine(rep?.text);
              const itemStructural = Boolean(rep?.structural || isStructuralItem(rep?.text));
              if (itemStructural) stepStructural = true;
              if (info && nextText) {
                typingQueue.push({
                  index: info.index,
                  charOffset: 0,
                  deleteCount: cpLen(info.text),
                  originalSlice: info.text,
                  text: nextText,
                  structural: itemStructural,
                  expectedDocumentGeneration: info.generation,
                });
              }
            }
          } else if (kind === "doc.replace_paragraphs") {
            const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
            const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
            const end = Number.isInteger(op.endIndex) ? Math.max(start, op.endIndex) : start + items.length - 1;
            const spanCount = Math.min(items.length, end - start + 1, MAX_HWP_REAL_STEPS);
            stepStructural = items.some((it) => isStructuralItem(it));
            for (let k = 0; k < spanCount; k += 1) {
              const info = hwpApi.paragraphInfo(start + k);
              const nextText = plainLine(items[k]);
              if (info && nextText) {
                typingQueue.push({
                  index: info.index,
                  charOffset: 0,
                  deleteCount: cpLen(info.text),
                  originalSlice: info.text,
                  text: nextText,
                  structural: stepStructural || isStructuralItem(items[k]),
                  expectedDocumentGeneration: info.generation,
                });
              }
            }
          } else if (kind === "doc.append") {
            const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
            const info = hwpApi.paragraphInfo("end");
            const combined = items.slice(0, MAX_HWP_REAL_STEPS).map(plainLine).filter(Boolean).join(" / ");
            stepStructural = items.some((it) => isStructuralItem(it));
            if (info && combined) {
              const prefix = info.text.length > 0 ? " " : "";
              typingQueue.push({
                index: info.index,
                charOffset: cpLen(info.text),
                deleteCount: 0,
                originalSlice: "",
                text: prefix + combined,
                structural: stepStructural,
                expectedDocumentGeneration: info.generation,
              });
            }
          }
        } else {
          stepStructural = Boolean(host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.isDocReplaceStructural?.(op));
        }
        const typing = typingQueue[0] || null;
        return {
          steps: [
            {
              act: "hwp",
              label,
              index,
              structural: stepStructural,
              typing,
              typingQueue,
              getFrame: () => hwpApi.frame?.() ?? null,
              getRect: () => hwpApi.paragraphRect?.(index) ?? null,
              getRectFor: (targetIndex) => hwpApi.paragraphRect?.(targetIndex) ?? null,
              previewText: typingQueue.length > 0 ? (params) => hwpApi.previewText(params) : null,
              run: () => applyHwpOperations([op]),
            },
          ],
          locations: [{ module: "HWP", label, paragraphIndex: index === "end" ? 0 : Number(index) }],
        };
      },
    };
  }

  /** `copilot-actions.js`가 쓰는 한 덩어리: 구간 가르기(`segment`)와 한 턴 적용(`apply`). */
  function createRealPerformance(deps) {
    const { document, performer, createCursor, createTypist = host.__CONSORSOFFICE_COPILOT_TYPING__?.createTypist, isEmbedHwp } = deps;
    const planners = {};
    for (const [mod, [key, factory]] of Object.entries(PLAN_PARTS)) {
      if (host[key]) planners[mod] = host[key][factory](deps);
    }
    const embedHwpPlanner = deps.hwpApi && deps.applyHwpOperations ? createEmbedHwpPlanner(deps) : null;
    // 내장 HWP 편집기에는 전용 브리지 계획기를, 옛 편집기 HWP에는 문서 계획기를 쓴다(PD-432).
    Object.defineProperty(planners, "HWP", { enumerable: true, get: () => (isEmbedHwp() ? embedHwpPlanner : planners.DOC) });
    const real = host.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
      document,
      win: host,
      createCursor,
      createTypist,
      canAutoScroll: deps.canAutoScroll,
      onPresenceCursor: deps.onPresenceCursor,
      captureSnapshot: () => deps.captureWorkspaceSnapshot(false),
      restoreSnapshot: deps.restoreWorkspaceSnapshot,
      settle: async () => deps.getSheetController()?.drainInFlightSheetWork?.(),
      planners,
    });
    const turn = createRealTurn({
      real,
      performer,
      applyOperations: deps.applyOperations,
      restoreSnapshot: deps.restoreWorkspaceSnapshot,
      rollbackSheetStep: deps.rollbackSheetStep,
      rollbackDocDelta: deps.rollbackDocDelta,
      beginGroup: () => deps.beginHistoryGroup?.(),
      endGroup: () => deps.endHistoryGroup?.(),
      commit: deps.commit,
      // 화면 조작이 바꾼 문서의 뒷정리(내부 경로의 `touchedDoc`와 같다).
      afterReal: (mod) => {
        if (mod !== "DOC" && mod !== "HWP") return;
        host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
        host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document);
        const panels = deps.getWorkspacePanels();
        panels?.saveActiveDocTabState?.();
        panels?.computeSmartStats?.();
        panels?.renderModuleOutline?.(mod);
      },
      setActiveRun: deps.setActiveRun,
      endRun: deps.endRun,
      createCursor: deps.createCursor,
      onPresenceCursor: deps.onPresenceCursor,
      isInstantApply: deps.isInstantApply,
      isEmbedHwp,
      win: host,
    });
    return { segment: real.segment, apply: turn.apply };
  }

  host.__CONSORSOFFICE_COPILOT_REAL_TURN__ = Object.freeze({ createRealTurn, createRealPerformance, createEmbedHwpPlanner });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
