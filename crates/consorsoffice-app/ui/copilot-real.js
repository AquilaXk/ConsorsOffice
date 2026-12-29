// 직접 썼다(PD-392): 코파일럿 포인터가 연산을 실제 화면 조작으로 해 보이는 실행기다. 연산마다 모듈별 계획 표(`copilot-real-*.js`)가 "UI 단계 목록"을 만들고
// (대상 요소를 찾는 함수 + click/dblclick/contextmenu/drag/select/type/key), 이 실행기가 단계마다 포인터를 대상 위로 보낸 뒤 `copilot-actuator.js`로 실제 이벤트를 보내
// 앱의 원래 처리기가 변경을 만들게 한다. 단계 뒤에는 기대 상태를 검사한다.
//
// 안전: 단계가 실패하거나(요소 없음, 가려짐, 기대 상태가 다름) 사용자가 손을 대면(믿을 수 있는 pointerdown·mousedown·keydown) 멈추고, 하던 연산이 낸 변경은 연산 시작 때 뜬
// 작업공간 스냅숏으로 되돌린 뒤 남은 연산을 돌려준다. 부르는 쪽(`copilot-actions.js`)이 남은 연산을 내부 경로(`applyOperations`)로 적용하므로 최종 결과는 내부 경로만 썼을 때와 같다.
// 끝난 연산의 되돌리기 기록은 부르는 쪽이 만든 역사 묶음(`beginHistoryGroup`)이 삼키고 한 턴을 한 단계로 남긴다.

(function (host) {
  "use strict";

  // 한 응답에서 UI로 하는 단계(셀·문단·레코드 단위) 수 상한. 기존 연출 상한(`copilot-perform.js`의 `MAX_ANIMATED_TARGETS`)과 같다.
  const MAX_REAL_UNITS = 60;
  const PRESS_MS = 90;
  const GAP_MS = 60;
  const SELECT_HOLD_MS = 90;
  const DRAG_MS = 380;
  const EXPECT_MS = 1500;
  const POLL_MS = 25;
  const CELL_TYPE_SPEED = 32;
  const CELL_TYPE_MS = 900;
  const DOC_TYPE_SPEED = 28;
  const DOC_TYPE_MS = 5200;
  const DOC_SENTENCE_PAUSE_MS = 140;

  class Aborted extends Error {
    constructor(kind) {
      super("copilot-real aborted: " + kind);
      this.kind = kind;
    }
  }
  class StepFailed extends Error {}

  const box = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom });
  const screenRectOf = (el) => (typeof el?.getBoundingClientRect === "function" ? (host.__CONSORSOFFICE_ZOOM__?.screenRect?.(el) ?? el.getBoundingClientRect()) : null);
  const screenBoxOf = (el) => {
    const r = screenRectOf(el);
    return r ? box(r) : null;
  };
  const screenRectForNode = (rect, node) => (rect ? (host.__CONSORSOFFICE_ZOOM__?.toScreenRect?.(rect, node) ?? rect) : null);
  const visualScaleOf = (node) => host.__CONSORSOFFICE_ZOOM__?.visualScale?.(node) ?? 1;
  const screenRangeRects = (range) => {
    const node = range?.startContainer;
    return Array.from(range?.getClientRects?.() || []).map((r) => box(screenRectForNode(r, node)));
  };
  const screenRangeBound = (range) => {
    const raw = range?.getBoundingClientRect?.();
    return raw ? screenRectForNode(raw, range?.startContainer) : null;
  };

  /** 글 위치(문자 수)를 요소 안의 글 노드 위치로. */
  function textPoint(el, offset) {
    const walker = el.ownerDocument.createTreeWalker(el, 4);
    let left = offset;
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      last = node;
      if (left <= node.data.length) return { node, offset: left };
      left -= node.data.length;
    }
    return last ? { node: last, offset: last.data.length } : { node: el, offset: 0 };
  }

  function textRange(el, from, to) {
    const range = el.ownerDocument.createRange();
    const a = textPoint(el, from);
    const b = textPoint(el, to);
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return range;
  }

  function createRealRunner(deps) {
    const { document, win = host, createCursor, createTypist, captureSnapshot, restoreSnapshot, settle = async () => {}, planners = {} } = deps;
    const sleep = (ms) => new Promise((resolve) => win.setTimeout(resolve, ms));

    /** 응답의 연산을 UI로 하는 구간과 내부 경로로 하는 구간으로 가른다. 순서는 그대로다. */
    function segment(mod, operations) {
      const planner = planners[mod];
      // 화면 배치와 글 넣기 명령이 없는 환경(레이아웃 없는 시험용 DOM)에서는 조작할 수 없다: 전부 내부 경로(연출)다.
      if (typeof document.elementFromPoint !== "function" || typeof document.execCommand !== "function") return [{ real: false, ops: operations }];
      const out = [];
      let used = 0;
      for (const op of operations) {
        const units = planner?.supports(op) || 0;
        const real = units > 0 && used + units <= MAX_REAL_UNITS;
        if (real) used += units;
        const last = out.at(-1);
        if (last && last.real === real) last.ops.push(op);
        else out.push({ real, ops: [op] });
      }
      return out;
    }

    function run(mod, operations, options = {}) {
      const planner = planners[mod];
      // 한 턴 안의 여러 구간이 같은 커서를 이어 쓰면 부르는 쪽(`copilot-real-turn.js`)이 만들고 정리한다.
      const sharedCursor = options?.cursor || null;
      const ownsCursor = !sharedCursor;
      const cursor = sharedCursor || createCursor();
      const resume = Boolean(sharedCursor && options?.resume);
      const canAutoScroll = () => (typeof options?.canAutoScroll === "function"
        ? Boolean(options.canAutoScroll())
        : (typeof deps.canAutoScroll === "function" ? Boolean(deps.canAutoScroll()) : true));
      const actuator = host.__CONSORSOFFICE_COPILOT_ACTUATOR__.createActuator({ document, win });
      let abort = null;
      let typing = null;
      let paused = false;
      const guard = () => {
        if (abort) throw new Aborted(abort);
      };
      const trigger = (kind) => {
        if (abort) return;
        abort = kind;
        typing?.stop();
        cursor.interrupt();
      };
      const onHands = (event) => {
        if (!event.isTrusted || event.target?.closest?.("#eo-copilot-shell")) return;
        if (event.type === "keydown" && ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
        trigger("hands");
      };
      const handEvents = ["pointerdown", "mousedown", "keydown"];

      const hold = async (ms) => {
        await sleep(ms);
        guard();
      };

      async function waitFor(check, label) {
        for (let waited = 0; ; waited += POLL_MS) {
          if (check()) return;
          if (waited >= EXPECT_MS) throw new StepFailed("기대한 상태가 되지 않았습니다: " + (label || ""));
          await hold(POLL_MS);
        }
      }

      const need = (step) => {
        const el = step.find?.();
        if (!el || !el.isConnected) throw new StepFailed("대상 요소를 찾지 못했습니다: " + (step.label || ""));
        return el;
      };

      function ensureToolbarItemVisible(el) {
        const vp = el?.closest?.(".tb-scroll-viewport");
        if (!vp || typeof vp.getBoundingClientRect !== "function" || typeof el.getBoundingClientRect !== "function") return;
        const maxScroll = Math.max(0, (vp.scrollWidth || 0) - (vp.clientWidth || 0));
        if (maxScroll <= 1) return;
        const vr = vp.getBoundingClientRect();
        const er = el.getBoundingClientRect();
        const pad = 8;
        if (er.left < vr.left + pad) {
          vp.scrollLeft = Math.max(0, (vp.scrollLeft || 0) - (vr.left + pad - er.left));
        } else if (er.right > vr.right - pad) {
          vp.scrollLeft = Math.min(maxScroll, (vp.scrollLeft || 0) + (er.right - (vr.right - pad)));
        }
      }

      const isChromeControl = (node) => Boolean(node?.closest?.(
        '#slide-toolbar, #board-toolbar, #icon-toolbar, #eo-ribbon-tab-body, .tb-scrollable, [role="toolbar"], [role="menubar"], [role="menu"], .menu-dropdown',
      ));

      async function pointAt(el, hint) {
        ensureToolbarItemVisible(el);
        if (canAutoScroll() || isChromeControl(el)) el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        let spot = actuator.pointIn(el, hint);
        if (!spot) {
          el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          spot = actuator.pointIn(el, hint);
        }
        if (!spot) {
          el.scrollIntoView?.({ block: "center", inline: "center" });
          spot = actuator.pointIn(el, hint);
        }
        if (!spot) throw new StepFailed("대상 요소가 가려졌거나 화면 밖입니다");
        await cursor.moveTo(spot.x, spot.y);
        guard();
        actuator.moveTo(spot.x, spot.y);
        return spot;
      }

      async function pressOnce(opts) {
        cursor.press(true);
        actuator.down(opts);
        await hold(PRESS_MS);
        actuator.up();
        cursor.press(false);
      }

      async function dragBetween(from, to, onFrame) {
        cursor.press(true);
        actuator.down();
        await cursor.animate(DRAG_MS, (k) => {
          const x = from.x + (to.x - from.x) * k;
          const y = from.y + (to.y - from.y) * k;
          cursor.place(x, y);
          actuator.moveTo(x, y);
          onFrame?.(x, y);
        });
        guard();
        actuator.up();
        cursor.press(false);
      }

      const liveSelectionRects = () => {
        const sel = win.getSelection?.();
        return sel?.rangeCount ? screenRangeRects(sel.getRangeAt(0)) : [];
      };

      let measureCtx = null;
      function measureTextWidth(text, font) {
        if (!text) return 0;
        try {
          if (!measureCtx && typeof document.createElement === "function") {
            measureCtx = document.createElement("canvas").getContext?.("2d") || null;
          }
          if (measureCtx) {
            if (font) measureCtx.font = font;
            return measureCtx.measureText(text).width;
          }
        } catch { /* canvas 미지원 하네스 */ }
        return text.length * 8;
      }

      function measureInputCaretRect(field) {
        const rect = screenRectOf(field);
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        const k = visualScaleOf(field);
        const cs = win.getComputedStyle?.(field);
        const padL = (Number.parseFloat(cs?.paddingLeft) || 4) * k;
        const padR = (Number.parseFloat(cs?.paddingRight) || 4) * k;
        const padT = (Number.parseFloat(cs?.paddingTop) || 2) * k;
        const borderL = (Number.parseFloat(cs?.borderLeftWidth) || 0) * k;
        const borderR = (Number.parseFloat(cs?.borderRightWidth) || 0) * k;
        const borderT = (Number.parseFloat(cs?.borderTopWidth) || 0) * k;
        const fontSize = Number.parseFloat(cs?.fontSize) || 13;
        const lineHeight = (Number.parseFloat(cs?.lineHeight) || Math.round(fontSize * 1.3)) * k;
        const font = (cs?.font && cs.font.trim()) || `${cs?.fontWeight || "400"} ${fontSize}px ${cs?.fontFamily || "sans-serif"}`;
        const fullValue = String(field.value || "");
        let pos = fullValue.length;
        try {
          if (typeof field.selectionEnd === "number") pos = field.selectionEnd;
        } catch { /* 숫자/날짜 입력칸 예외 */ }
        const prefix = fullValue.slice(0, pos);
        const isTextarea = field.tagName === "TEXTAREA";
        const prefixLines = isTextarea ? prefix.split("\n") : [prefix];
        const rowIndex = prefixLines.length - 1;
        const linePrefix = prefixLines[rowIndex];
        const allLines = isTextarea ? fullValue.split("\n") : [fullValue];
        const currentLine = allLines[rowIndex] ?? linePrefix;
        const prefixW = measureTextWidth(linePrefix, font) * k;
        const innerLeft = rect.left + borderL + padL;
        const innerRight = Math.max(innerLeft + 2, rect.right - borderR - padR);
        const innerWidth = Math.max(2, innerRight - innerLeft);
        const scrollL = (field.scrollLeft || 0) * k;
        const scrollT = (field.scrollTop || 0) * k;
        let left;
        if (cs?.textAlign === "right") {
          const lineW = measureTextWidth(currentLine, font) * k;
          left = innerRight - Math.max(0, lineW - prefixW) - scrollL;
        } else if (cs?.textAlign === "center") {
          const lineW = measureTextWidth(currentLine, font) * k;
          left = innerLeft + Math.max(0, (innerWidth - lineW) / 2) + prefixW - scrollL;
        } else {
          left = innerLeft + prefixW - scrollL;
        }
        left = Math.min(innerRight, Math.max(innerLeft, left));
        const height = Math.min(Math.max(12, Math.round(lineHeight)), Math.max(12, Math.round(rect.height - 2)));
        let top;
        if (isTextarea) {
          const rawTop = rect.top + borderT + padT + rowIndex * lineHeight - scrollT;
          top = Math.min(rect.bottom - height - 1, Math.max(rect.top + 1, rawTop));
        } else {
          top = rect.top + Math.max(1, Math.round((rect.height - height) / 2));
        }
        return { left, top, height };
      }

      function resolveDocBlock(el) {
        if (!el || el.id !== "doc-editor") return el;
        const sel = win.getSelection?.();
        let node = sel?.focusNode;
        if (node && node.nodeType !== 1) node = node.parentElement;
        while (node && node.parentElement && node.parentElement !== el) node = node.parentElement;
        return node && node.parentElement === el && !node.classList?.contains("doc-page-layer") ? node : el;
      }

      function showCaret(fallbackEl) {
        const active = document.activeElement;
        if (/^(INPUT|TEXTAREA)$/.test(active?.tagName || "")) {
          const fieldCaret = measureInputCaretRect(active);
          if (!fieldCaret) return cursor.setCaret(null);
          cursor.setCaret(fieldCaret);
          cursor.place(fieldCaret.left + 2, fieldCaret.top + fieldCaret.height / 2);
          return;
        }
        const sel = win.getSelection?.();
        let rect = null;
        if (sel?.rangeCount) {
          const range = sel.getRangeAt(0).cloneRange();
          range.collapse(false);
          const collapsed = screenRangeRects(range).at(-1);
          if (collapsed && collapsed.height > 0) {
            rect = { left: collapsed.right, top: collapsed.top, height: collapsed.height };
          } else if (range.startContainer?.nodeType === 3 && range.startOffset > 0) {
            // WebKit은 빈 접힌 Range의 getClientRects()가 비어 있을 수 있으므로 직전 한 글자의 오른쪽 끝을 잰다.
            try {
              const charRange = document.createRange();
              charRange.setStart(range.startContainer, range.startOffset - 1);
              charRange.setEnd(range.startContainer, range.startOffset);
              const prev = screenRangeRects(charRange).at(-1);
              if (prev && prev.height > 0) rect = { left: prev.right, top: prev.top, height: prev.height };
            } catch { /* fallback below */ }
          }
          if (!rect) {
            const bound = screenRangeBound(range);
            if (bound && bound.height > 0) rect = { left: bound.right, top: bound.top, height: bound.height };
          }
        }
        if (!rect && fallbackEl?.getBoundingClientRect) {
          const block = resolveDocBlock(fallbackEl);
          const br = screenRectOf(block);
          if (br && br.width > 0 && br.height > 0 && block.id !== "doc-editor") {
            const cs = win.getComputedStyle?.(block);
            const k = visualScaleOf(block);
            const lh = (Number.parseFloat(cs?.lineHeight) || Number.parseFloat(cs?.fontSize) || 18) * k;
            rect = { left: br.left + (Number.parseFloat(cs?.paddingLeft) || 0) * k, top: br.top + (Number.parseFloat(cs?.paddingTop) || 0) * k, height: Math.min(br.height, Math.max(14, Math.round(lh))) };
          }
        }
        if (!rect || rect.height <= 0) return cursor.setCaret(null);
        cursor.setCaret(rect);
        cursor.place(rect.left + 2, rect.top + rect.height / 2);
      }

      async function selectText(step) {
        const el = need(step);
        const length = el.textContent.length;
        const from = step.from ?? 0;
        const to = Math.min(step.to ?? length, length);
        const rects = to > from ? screenRangeRects(textRange(el, from, to)) : [];
        if (rects.length === 0) {
          const spot = await pointAt(el, step.hint);
          const elBox = screenBoxOf(el);
          if (elBox) cursor.setSelection([elBox]);
          await pressOnce();
          const caret = textPoint(el, from);
          win.getSelection().collapse(caret.node, caret.offset);
          return spot;
        }
        const first = rects[0];
        const last = rects.at(-1);
        const start = { x: first.left + 1, y: first.top + first.height / 2 };
        const end = { x: last.right - 1, y: last.top + last.height / 2 };
        const hit = document.elementFromPoint(start.x, start.y);
        if (!hit || !(hit === el || el.contains(hit))) throw new StepFailed("글 위에서 시작할 수 없습니다");
        await cursor.moveTo(start.x, start.y);
        guard();
        actuator.moveTo(start.x, start.y);
        await dragBetween(start, end, () => cursor.setSelection(liveSelectionRects()));
        // 끌어 잡은 범위를 글자 단위로 바로잡는다(끝점 반올림으로 한 글자가 모자라거나 넘칠 수 있다).
        const exact = textRange(el, from, to);
        win.getSelection().setBaseAndExtent(exact.startContainer, exact.startOffset, exact.endContainer, exact.endOffset);
        cursor.setSelection(liveSelectionRects());
        if (to > from) await hold(SELECT_HOLD_MS);
        return start;
      }

      async function typeText(step) {
        const target = step.find ? need(step) : document.activeElement;
        if (target && document.activeElement !== target) target.focus?.({ preventScroll: true });
        // 글을 치는 동안 상자·셀 틀(.slide-el, .board-node, td[data-cell])은 틀 강조를 유지하고, 문서 문단은 기존 선택 띠를 지워 캐럿만 선명하게 보인다.
        const boundedFrame = target?.closest?.(".slide-el, .board-node, td[data-cell]") || null;
        const boundedBox = screenBoxOf(boundedFrame);
        if (boundedBox) {
          cursor.setSelection([boundedBox]);
        } else {
          cursor.setSelection([]);
        }
        const caretHost = resolveDocBlock(target);
        const fullText = String(step.text ?? "");
        const typingApi = host.__CONSORSOFFICE_COPILOT_TYPING__;
        const split = typingApi?.splitFirstCodePoint
          ? typingApi.splitFirstCodePoint(fullText)
          : (() => {
            if (!fullText) return { first: "", firstLen: 0, rest: "" };
            const firstLen = fullText.codePointAt(0) > 0xffff ? 2 : 1;
            return { first: fullText.slice(0, firstLen), firstLen, rest: fullText.slice(firstLen) };
          })();

        // 3단계 편집 ②: 첫 글자로 선택 영역을 즉시 교체하고 캐럿·이름표 커서를 따라가게 한다.
        if (split.first) {
          actuator.typeText(split.first);
          showCaret(caretHost);
          guard();
        } else {
          showCaret(caretHost);
        }
        if (!split.rest) {
          cursor.setCaret(null);
          return;
        }

        // 3단계 편집 ③: 나머지 글자 단위 순차 삽입.
        let typed = 0;
        let failure = null;
        const speedOpts = step.fast
          ? { typeSpeed: CELL_TYPE_SPEED, maxTotalMs: CELL_TYPE_MS, sentencePauseMs: 50 }
          : { typeSpeed: DOC_TYPE_SPEED, maxTotalMs: DOC_TYPE_MS, sentencePauseMs: DOC_SENTENCE_PAUSE_MS };
        typing = createTypist({ onBlink: (idle) => cursor.setIdle(idle), ...speedOpts });
        await typing.type(split.rest, (prefix) => {
          try {
            actuator.typeText(prefix.slice(typed));
            typed = prefix.length;
            showCaret(caretHost);
          } catch (error) {
            failure = error;
            typing.stop();
          }
        });
        typing = null;
        if (failure) throw failure;
        guard();
        cursor.setCaret(null);
      }

      async function runStep(step) {
        guard();
        if (step.act === "click" || step.act === "contextmenu" || step.act === "dblclick") {
          const el = need(step);
          await pointAt(el, step.hint);
          if (step.mark !== false) {
            const elBox = screenBoxOf(el);
            if (elBox) cursor.setSelection([elBox]);
          }
          const opts = { ...step.mods, ...(step.act === "contextmenu" ? { button: 2 } : {}) };
          await pressOnce(opts);
          if (step.act === "dblclick") {
            await hold(GAP_MS);
            await pressOnce(opts);
          }
        } else if (step.act === "select") {
          await selectText(step);
        } else if (step.act === "drag") {
          const el = need(step);
          const from = await pointAt(el, step.hint);
          const to = step.to(el, from);
          const onFrame = typeof step.selectionRect === "function"
            ? (x, y) => {
              const r = step.selectionRect(x, y, el, from, to);
              if (r) cursor.setSelection([r]);
            }
            : undefined;
          await dragBetween(from, to, onFrame);
          if (typeof step.selectionRect === "function") {
            const finalRect = step.selectionRect(to.x, to.y, el, from, to);
            if (finalRect) cursor.setSelection([finalRect]);
          }
        } else if (step.act === "type") {
          await typeText(step);
        } else if (step.act === "key") {
          actuator.press(step.key, step.mods);
          await hold(GAP_MS);
        } else if (step.act === "setValue") {
          const el = need(step);
          const rect = screenRectOf(el);
          if (rect && rect.width > 0 && rect.height > 0) {
            await cursor.moveTo(rect.left + rect.width / 2, rect.top + rect.height / 2);
            guard();
            if (step.mark !== false) cursor.setSelection([box(rect)]);
          }
          if (typeof step.checked === "boolean") {
            el.checked = step.checked;
          } else if (step.value !== undefined) {
            el.value = String(step.value);
            host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(el);
          }
          el.dispatchEvent?.(new (win.Event || Event)("input", { bubbles: true }));
          el.dispatchEvent?.(new (win.Event || Event)("change", { bubbles: true }));
          await hold(GAP_MS);
        } else if (step.act === "hwp") {
          const frame = step.getFrame?.();
          const frameRect = screenRectOf(frame);
          if (!frameRect || frameRect.width <= 0 || frameRect.height <= 0) {
            throw new StepFailed("HWP 편집기 프레임을 찾을 수 없습니다");
          }
          let asked = null;
          try {
            asked = (await step.getRect?.()) || null;
          } catch {
            asked = null;
          }
          guard();
          const targetRect = asked && asked.width > 0 && asked.height > 0
            ? { left: asked.left, top: asked.top, width: asked.width, height: asked.height, right: asked.left + asked.width, bottom: asked.top + asked.height }
            : null;
          const inside = targetRect && targetRect.right > frameRect.left && targetRect.left < frameRect.right && targetRect.bottom > frameRect.top && targetRect.top < frameRect.bottom;
          const rawQueue = Array.isArray(step.typingQueue) && step.typingQueue.length > 0
            ? step.typingQueue
            : (step.typing ? [step.typing] : []);
          const firstQueueItem = rawQueue[0] || null;
          const firstDeleteCount = firstQueueItem
            ? (Number.isInteger(firstQueueItem.deleteCount) ? firstQueueItem.deleteCount : Array.from(String(firstQueueItem.originalSlice ?? "")).length)
            : (step.index === "end" ? 0 : 1);
          const skipInitialHighlight = Boolean(step.structural || firstQueueItem?.structural || firstDeleteCount <= 0);
          if (inside) {
            if (!skipInitialHighlight) cursor.setSelection([targetRect]);
            await cursor.moveTo(targetRect.left + 4, targetRect.top + targetRect.height / 2);
          } else {
            await cursor.moveTo(frameRect.left + frameRect.width / 2, frameRect.top + frameRect.height / 2);
          }
          guard();
          cursor.press(true);
          await hold(PRESS_MS);
          cursor.press(false);
          const reducedMotion = Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
          const queueItems = rawQueue.map((item) => ({ item, chars: Array.from(String(item?.text ?? "")) }))
            .filter(({ chars }) => chars.length > 0);
          const totalTypingChars = queueItems.reduce((sum, entry) => sum + entry.chars.length, 0);
          if (queueItems.length > 0 && typeof step.previewText === "function" && !reducedMotion && totalTypingChars <= 480) {
            const mutations = [];
            let completedAll = true;
            const chunkSize = totalTypingChars > 140 ? 3 : totalTypingChars > 70 ? 2 : 1;
            const totalTicks = Math.max(1, Math.ceil(totalTypingChars / chunkSize));
            const perTickMs = Math.max(16, Math.min(Math.round((1000 * chunkSize) / DOC_TYPE_SPEED), Math.round(DOC_TYPE_MS / totalTicks)));
            const placeCaret = (caret) => {
              if (!caret) return;
              cursor.setCaret(caret);
              cursor.place(caret.left + 2, caret.top + caret.height * 0.7);
            };
            try {
              for (let qIdx = 0; qIdx < queueItems.length; qIdx += 1) {
                const { item, chars } = queueItems[qIdx];
                guard();
                const origDeleteCount = Number.isInteger(item.deleteCount) ? item.deleteCount : Array.from(String(item.originalSlice ?? "")).length;
                const skipItemHighlight = Boolean(item.structural || step.structural || origDeleteCount <= 0);
                if (qIdx > 0 && typeof step.getRectFor === "function") {
                  let nextAsked = null;
                  try { nextAsked = (await step.getRectFor(item.index)) || null; } catch { nextAsked = null; }
                  guard();
                  if (nextAsked && nextAsked.width > 0 && nextAsked.height > 0) {
                    const nextRect = { left: nextAsked.left, top: nextAsked.top, width: nextAsked.width, height: nextAsked.height, right: nextAsked.left + nextAsked.width, bottom: nextAsked.top + nextAsked.height };
                    if (nextRect.right > frameRect.left && nextRect.left < frameRect.right && nextRect.bottom > frameRect.top && nextRect.top < frameRect.bottom) {
                      if (!skipItemHighlight) cursor.setSelection([nextRect]);
                      await cursor.moveTo(nextRect.left + 4, nextRect.top + nextRect.height / 2);
                      guard();
                      cursor.press(true);
                      await hold(PRESS_MS);
                      cursor.press(false);
                    }
                  }
                }
                if (!skipItemHighlight) {
                  await hold(SELECT_HOLD_MS);
                  guard();
                }
                cursor.setSelection([]);
                let record = { item, appliedLen: 0 };
                let startCharIdx = 0;
                if (origDeleteCount > 0) {
                  // 3단계 편집 ②: 첫 글자(코드 포인트)로 교체 구간을 즉시 바꿔 빈 깜박임을 없앤다.
                  const firstChar = chars[0] || "";
                  const replaced = await step.previewText({
                    index: item.index,
                    charOffset: item.charOffset,
                    deleteCount: origDeleteCount,
                    text: firstChar,
                    expectedDocumentGeneration: item.expectedDocumentGeneration,
                    render: true,
                  });
                  if (!replaced) { completedAll = false; break; }
                  record.appliedLen = Number.isInteger(replaced.appliedLength) && replaced.appliedLength >= 0
                    ? replaced.appliedLength
                    : (firstChar ? 1 : 0);
                  mutations.push(record);
                  placeCaret(replaced.caret);
                  startCharIdx = firstChar ? 1 : 0;
                } else {
                  mutations.push(record);
                }
                let completedChars = startCharIdx;
                for (let cIdx = startCharIdx; cIdx < chars.length; cIdx += chunkSize) {
                  guard();
                  const slice = chars.slice(cIdx, cIdx + chunkSize);
                  const chunkText = slice.join("");
                  const stepStart = Date.now();
                  const next = await step.previewText({
                    index: item.index,
                    charOffset: item.charOffset + record.appliedLen,
                    deleteCount: 0,
                    text: chunkText,
                    expectedDocumentGeneration: item.expectedDocumentGeneration,
                    render: true,
                  });
                  if (!next) { completedAll = false; break; }
                  record.appliedLen += Number.isInteger(next.appliedLength) && next.appliedLength >= 0 ? next.appliedLength : slice.length;
                  completedChars += slice.length;
                  placeCaret(next.caret);
                  const pauseExtra = /[.!?。]/.test(slice.at(-1) || "") ? DOC_SENTENCE_PAUSE_MS : 0;
                  const waitMs = Math.max(0, perTickMs + pauseExtra - (Date.now() - stepStart));
                  if (waitMs > 0) await hold(waitMs);
                }
                if (completedChars < chars.length) {
                  completedAll = false;
                  break;
                }
              }
            } catch (err) {
              completedAll = false;
              if (err instanceof Aborted) throw err;
              // Preview RPC unavailable or refused: fall through to atomic commit.
            } finally {
              cursor.setCaret(null);
              for (let mIdx = mutations.length - 1; mIdx >= 0; mIdx -= 1) {
                const { item, appliedLen } = mutations[mIdx];
                if (appliedLen === 0 && !item.originalSlice) continue;
                try {
                  await step.previewText({
                    index: item.index,
                    charOffset: item.charOffset,
                    deleteCount: appliedLen,
                    text: item.originalSlice,
                    expectedDocumentGeneration: item.expectedDocumentGeneration,
                    render: !completedAll && mIdx === 0,
                  });
                } catch {
                  // Ignore restore failure when document generation changed.
                }
              }
            }
          }
          guard();
          const applied = await step.run?.();
          guard();
          if (!applied || applied.applied !== true) throw new StepFailed("HWP 편집기 명령 적용 실패: " + (step.label || ""));
          await hold(GAP_MS);
        } else if (step.act === "pan") {
          const spatial = host.__CONSORSOFFICE_COPILOT_SPATIAL__;
          const reducedMotion = Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
          if (canAutoScroll() && spatial && step.boardBounds) {
            const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.() || host.__CONSORSOFFICE_BOARD_STUDIO__ || null;
            const canvas = screenBoxOf(document.querySelector?.("#board-viewport"));
            const bounds = typeof step.boardBounds === "function" ? step.boardBounds() : step.boardBounds;
            if (studio && canvas && bounds) {
              await spatial.panBoardToBounds(studio, bounds, { canvasRect: canvas, cursor, reducedMotion });
            }
          } else if (canAutoScroll() && spatial && typeof step.slideFrame === "function") {
            const stage = document.getElementById("slide-stage-box");
            const targetFrame = step.slideFrame();
            if (stage && targetFrame) {
              await spatial.focusSlideArea(stage, targetFrame, { cursor, reducedMotion });
            }
          }
          guard();
        } else if (step.act === "wait") {
          await hold(step.ms);
        }
        if (step.expect) await waitFor(step.expect, step.label);
        await settle();
        guard();
      }

      async function execute(plan) {
        for (const step of plan.steps) await runStep(step);
        await hold(GAP_MS);
        cursor.setSelection([]);
      }

      // 사용자의 포커스와 글 선택을 기억했다가 끝난 뒤 되돌린다(요소가 이미 없으면 건너뛴다).
      function saveUserState() {
        const sel = win.getSelection?.();
        const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        const active = document.activeElement;
        return () => {
          if (active?.isConnected && active !== document.body) active.focus?.({ preventScroll: true });
          if (range?.startContainer?.isConnected && range.endContainer.isConnected) {
            const live = win.getSelection?.();
            live?.removeAllRanges();
            live?.addRange(range);
          }
        };
      }

      async function rollback(snap) {
        document.activeElement?.blur?.();
        for (const dlg of Array.from(document.querySelectorAll?.("dialog") || [])) {
          if (!dlg.open && !dlg.hasAttribute?.("open")) continue;
          if (typeof dlg.close === "function") dlg.close();
          else {
            dlg.open = false;
            dlg.removeAttribute?.("open");
          }
        }
        const filterPanel = document.getElementById("sheet-filter-panel");
        if (filterPanel && !filterPanel.hidden) {
          const esc = typeof win.KeyboardEvent === "function"
            ? new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })
            : { type: "keydown", key: "Escape", bubbles: true, preventDefault() {}, stopPropagation() {} };
          filterPanel.dispatchEvent?.(esc);
          filterPanel.hidden = true;
        }
        await restoreSnapshot(snap, undefined, { keepProtections: true, source: "internal-rollback" });
      }

      const done = (async () => {
        const restoreUser = saveUserState();
        const locations = [];
        let completed = 0;
        let failure = null;
        for (const type of handEvents) document.addEventListener(type, onHands, true);
        try {
          cursor.show();
          cursor.setStatus?.("editing");
          if (!resume) {
            deps.onPresenceCursor?.(cursor);
            const shell = screenRectOf(document.getElementById("eo-copilot-shell"));
            cursor.place(shell ? shell.left + 24 : 640, shell ? shell.top + 120 : 200);
          }
          for (const op of operations) {
            guard();
            const plan = planner.plan(op);
            if (!plan) {
              failure = new StepFailed("연산을 화면 조작으로 바꿀 수 없습니다");
              break;
            }
            const snap = captureSnapshot();
            try {
              await execute(plan);
            } catch (error) {
              // 변경은 연산 단위로 되돌린다. 끝난 연산은 그대로 남는다.
              await rollback(snap);
              failure = error;
              break;
            }
            completed += 1;
            locations.push(...plan.locations);
          }
          if (ownsCursor && !abort && !failure && typeof cursor.exit === "function") {
            const reducedMotion = Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
            await cursor.exit({ reducedMotion });
          }
        } finally {
          for (const type of handEvents) document.removeEventListener(type, onHands, true);
          if (ownsCursor) {
            deps.onPresenceCursor?.(null);
            cursor.hide();
            cursor.destroy();
          }
          actuator.dispose();
          restoreUser();
        }
        const kind = abort || (failure instanceof Aborted ? failure.kind : null);
        // 마지막 실행이 왜 내부 경로로 넘어갔는지 시험과 진단이 읽는다.
        host.__CONSORSOFFICE_COPILOT_REAL_LAST__ = { completed, aborted: kind, failure: failure && !(failure instanceof Aborted) ? String(failure.message || failure) : null };
        return { completed, locations, rest: operations.slice(completed), aborted: kind, failure };
      })();

      return {
        done,
        stop: () => trigger("stop"),
        discard: () => trigger("discard"),
        pause: () => { paused = true; typing?.pause?.(); },
        resume: () => { paused = false; typing?.resume?.(); },
        isPaused: () => Boolean(paused || typing?.paused),
        skip: () => { paused = false; typing?.finish?.(); },
      };
    }

    return { segment, run };
  }

  host.__CONSORSOFFICE_COPILOT_REAL__ = Object.freeze({ createRealRunner, MAX_REAL_UNITS, textRange, textPoint });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
