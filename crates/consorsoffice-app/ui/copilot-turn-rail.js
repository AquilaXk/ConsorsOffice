// 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
// 커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/web/timeline.js:1-211.
// 긴 대화의 사용자 차례를 왼쪽 세로 레일로 표시하고, 미리보기·그룹 접기·키보드 순회(WAI-ARIA)를 제공한다.

(function (host) {
  "use strict";

  const DOT = 10;
  const BAR = 16;
  const REACH = 168;
  const PREVIEW_MAX_WIDTH = 280;
  const PREVIEW_MIN_GAP = 8;

  function computeLayout(count, room) {
    if (count * DOT <= room) return { size: 1, bars: 0 };
    for (let size = 2; size < count; size += 1) {
      for (let bars = 1; bars * size <= count - 2; bars += 1) {
        if ((count - bars * size) * DOT + bars * BAR <= room) return { size, bars };
      }
    }
    return { size: 1, bars: 0 };
  }

  function formatKoTime(at) {
    if (!at) return "";
    try {
      return new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function formatKoDate(at) {
    if (!at) return "";
    try {
      return new Date(at).toLocaleString("ko-KR", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function createTurnRail({ document, bodyEl, threadEl, wrapEl, beforeJump }) {
    if (!document || !bodyEl || !threadEl || !wrapEl) {
      return { refresh: () => {}, hide: () => {}, destroy: () => {} };
    }

    const make = (tag, cls, text = "") => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    };

    const rail = make("nav", "eo-copilot-turn-rail");
    rail.id = "copilot-turn-rail";
    rail.setAttribute("aria-label", "대화 차례");

    const marks = make("div", "eo-copilot-turn-marks");
    rail.appendChild(marks);

    const preview = make("aside", "eo-copilot-turn-preview");
    preview.id = "copilot-turn-preview";
    preview.setAttribute("aria-label", "대화 미리보기");

    rail.hidden = true;
    preview.hidden = true;
    wrapEl.appendChild(rail);
    wrapEl.appendChild(preview);

    let turns = [];
    let active = -1;
    let shape = "";
    let anchor = null;
    let frame = 0;
    let closeTimer = 0;
    let dirty = true;

    const matchesPseudo = (el, sel) => {
      try {
        return typeof el.matches === "function" && el.matches(sel);
      } catch {
        return false;
      }
    };

    const engaged = () => (
      matchesPseudo(rail, ":hover")
      || matchesPseudo(preview, ":hover")
      || rail.contains(document.activeElement)
      || preview.contains(document.activeElement)
    );

    function hide() {
      clearTimeout(closeTimer);
      if (anchor) anchor.setAttribute("aria-expanded", "false");
      preview.hidden = true;
      anchor = null;
    }

    function leave() {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!engaged()) {
          hide();
          schedule();
        }
      }, 160);
    }

    function placePreview() {
      if (!anchor || preview.hidden) return;
      if (typeof bodyEl.getBoundingClientRect !== "function" || typeof anchor.getBoundingClientRect !== "function") return;
      const bounds = bodyEl.getBoundingClientRect();
      const mark = anchor.getBoundingClientRect();
      const maxH = Math.max(120, Math.round(bounds.height - PREVIEW_MIN_GAP * 2));
      const width = Math.min(PREVIEW_MAX_WIDTH, Math.max(160, Math.round(bounds.width - 36)));
      const left = Math.round(bounds.left + 26);
      preview.style.setProperty("--copilot-preview-max-h", maxH + "px");
      preview.style.setProperty("--copilot-preview-width", width + "px");
      preview.style.setProperty("--copilot-preview-left", left + "px");
      const ph = preview.getBoundingClientRect?.().height || 80;
      const top = Math.round(
        Math.max(bounds.top + PREVIEW_MIN_GAP, Math.min(mark.top - ph / 2, bounds.bottom - ph - PREVIEW_MIN_GAP))
      );
      preview.style.setProperty("--copilot-preview-top", top + "px");
    }

    function jump(index) {
      const turn = turns[index];
      if (!turn) return;
      hide();
      beforeJump?.();
      turn.node.tabIndex = -1;
      turn.node.focus?.({ preventScroll: true });
      if (typeof bodyEl.scrollTo === "function" && typeof turn.node.getBoundingClientRect === "function" && typeof bodyEl.getBoundingClientRect === "function") {
        const reduced = typeof host.matchMedia === "function" && host.matchMedia("(prefers-reduced-motion: reduce)").matches;
        bodyEl.scrollTo({
          top: (bodyEl.scrollTop || 0) + turn.node.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top - 12,
          behavior: reduced ? "instant" : "smooth",
        });
      } else if (typeof turn.node.scrollIntoView === "function") {
        turn.node.scrollIntoView();
      }
      active = index;
      syncActiveMarks();
    }

    function show(button, start, end) {
      clearTimeout(closeTimer);
      hide();
      anchor = button;
      button.setAttribute("aria-expanded", "true");
      const first = turns[start];
      const last = turns[end];
      if (!first) return;

      const title = make("div", "eo-copilot-turn-title", first.text);
      const meta = make("div", "eo-copilot-turn-meta");
      if (start === end) {
        meta.appendChild(make("span", "", `${start + 1} / ${turns.length}`));
        const dt = formatKoDate(first.at);
        if (dt) meta.appendChild(make("span", "", dt));
      } else {
        const range = first.at && last?.at ? `${formatKoTime(first.at)} – ${formatKoTime(last.at)} · ` : "";
        meta.textContent = `${range}${end - start + 1}개 차례 · ${start + 1}–${end + 1} / ${turns.length}`;
      }

      const nodes = [title, meta];
      if (start !== end) {
        const list = make("div", "eo-copilot-turn-list");
        for (let i = start; i <= end; i += 1) {
          const row = make("button", "eo-copilot-turn-row");
          row.type = "button";
          row.appendChild(make("span", "eo-copilot-turn-time", formatKoTime(turns[i].at) || String(i + 1)));
          row.appendChild(make("span", "eo-copilot-turn-excerpt", turns[i].text));
          row.setAttribute("aria-label", `차례 ${i + 1}: ${turns[i].text}`);
          row.addEventListener("click", () => jump(i));
          list.appendChild(row);
        }
        nodes.push(list);
      }
      preview.replaceChildren(...nodes);
      preview.hidden = false;
      placePreview();
    }

    function createMark(start, end) {
      const btn = make("button", "eo-copilot-turn-mark" + (start !== end ? " is-group" : ""));
      btn.type = "button";
      btn.dataset.start = String(start);
      btn.dataset.end = String(end);
      btn.setAttribute(
        "aria-label",
        start === end
          ? `차례 ${start + 1}: ${turns[start].text}`
          : `차례 ${start + 1}–${end + 1}: ${turns[start].text}`,
      );
      btn.setAttribute("aria-controls", preview.id);
      btn.setAttribute("aria-expanded", "false");
      btn.addEventListener("mouseenter", () => show(btn, start, end));
      btn.addEventListener("focus", () => show(btn, start, end));
      btn.addEventListener("click", () => jump(start));
      return btn;
    }

    function draw(plan) {
      hide();
      const children = [];
      for (let b = 0; b < plan.bars; b += 1) {
        children.push(createMark(b * plan.size, (b + 1) * plan.size - 1));
      }
      for (let i = plan.bars * plan.size; i < turns.length; i += 1) {
        children.push(createMark(i, i));
      }
      marks.replaceChildren(...children);
    }

    function syncActiveMarks() {
      const buttons = Array.from(marks.children || []);
      for (const btn of buttons) {
        const start = Number(btn.dataset.start);
        const end = Number(btn.dataset.end);
        const current = active >= start && active <= end;
        if (current) btn.setAttribute("aria-current", "step");
        else btn.removeAttribute("aria-current");
        btn.tabIndex = current ? 0 : -1;
      }
    }

    function update() {
      frame = 0;
      let changed = false;
      if (dirty) {
        dirty = false;
        const nodes = Array.from(threadEl.querySelectorAll(".eo-copilot-row--user"));
        changed = nodes.length !== turns.length || nodes.some((node, idx) => node !== turns[idx]?.node);
        if (changed) {
          turns = nodes.map((node) => ({
            node,
            text: (node.querySelector(".eo-copilot-msg-text")?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 240) || "질문",
            at: Number(node.querySelector("[data-at]")?.dataset.at) || 0,
          }));
        }
      }

      const showRail = turns.length >= 2;
      rail.hidden = !showRail;
      wrapEl.classList.toggle("has-turn-rail", showRail);
      if (!showRail) {
        active = -1;
        shape = "";
        marks.replaceChildren();
        hide();
        return;
      }

      const bounds = typeof bodyEl.getBoundingClientRect === "function"
        ? bodyEl.getBoundingClientRect()
        : { top: 0, height: 480 };
      const bodyHeight = bounds.height > 0 ? bounds.height : 480;

      if (typeof turns[0].node.getBoundingClientRect === "function" && bounds.height > 0) {
        let low = 0;
        let high = turns.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (turns[mid].node.getBoundingClientRect().top <= bounds.top + 64) low = mid + 1;
          else high = mid;
        }
        const atBottom = (bodyEl.scrollHeight || 0) - (bodyEl.clientHeight || 0) - (bodyEl.scrollTop || 0) < 2;
        active = atBottom ? turns.length - 1 : Math.max(0, low - 1);
      } else {
        active = turns.length - 1;
      }

      const plan = computeLayout(turns.length, Math.min(REACH, Math.max(60, bodyHeight - 24)));
      const nextShape = `${turns.length}:${plan.size}:${plan.bars}`;
      if (changed || (nextShape !== shape && !engaged())) {
        shape = nextShape;
        draw(plan);
      }
      syncActiveMarks();
      placePreview();
    }

    function schedule() {
      if (typeof host.requestAnimationFrame === "function") {
        if (!frame) frame = host.requestAnimationFrame(update);
      } else {
        update();
      }
    }

    function refresh() {
      dirty = true;
      update();
    }

    rail.addEventListener("keydown", (event) => {
      const buttons = Array.from(marks.children || []);
      const index = buttons.indexOf(document.activeElement);
      let next;
      if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
      else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = buttons.length - 1;
      if (next !== undefined) {
        event.preventDefault();
        event.stopPropagation?.();
        buttons[next]?.focus?.();
        return;
      }
      if (event.key === "ArrowRight" && !preview.hidden) {
        event.preventDefault();
        preview.querySelector("button")?.focus?.();
      }
    });

    for (const node of [rail, preview]) {
      node.addEventListener("mouseenter", () => clearTimeout(closeTimer));
      node.addEventListener("mouseleave", leave);
      node.addEventListener("focusout", leave);
    }

    const onDocKeydown = (event) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || preview.hidden) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      if (preview.contains(document.activeElement)) anchor?.focus?.({ preventScroll: true });
      hide();
    };
    const onDocPointerDown = (event) => {
      if (!rail.contains(event.target) && !preview.contains(event.target)) hide();
    };

    document.addEventListener("keydown", onDocKeydown, true);
    document.addEventListener("pointerdown", onDocPointerDown);
    marks.addEventListener("scroll", placePreview, { passive: true });
    bodyEl.addEventListener("scroll", schedule, { passive: true });
    host.addEventListener?.("resize", schedule);

    let resizeObs = null;
    if (typeof host.ResizeObserver === "function") {
      resizeObs = new host.ResizeObserver(schedule);
      resizeObs.observe(bodyEl);
    }
    let mutationObs = null;
    if (typeof host.MutationObserver === "function") {
      mutationObs = new host.MutationObserver(() => {
        dirty = true;
        schedule();
      });
      mutationObs.observe(threadEl, { childList: true });
    }

    function destroy() {
      hide();
      if (frame && typeof host.cancelAnimationFrame === "function") host.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onDocKeydown, true);
      document.removeEventListener("pointerdown", onDocPointerDown);
      marks.removeEventListener("scroll", placePreview);
      bodyEl.removeEventListener("scroll", schedule);
      host.removeEventListener?.("resize", schedule);
      resizeObs?.disconnect();
      mutationObs?.disconnect();
      rail.remove?.();
      preview.remove?.();
      wrapEl.classList.remove("has-turn-rail");
    }

    update();
    return { refresh, hide, destroy };
  }

  host.__CONSORSOFFICE_COPILOT_TURN_RAIL__ = Object.freeze({ computeLayout, createTurnRail });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
