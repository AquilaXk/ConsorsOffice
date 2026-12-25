(function (host) {
  "use strict";

  // Clean-room numeric spin-button field wrapper (PD-377, PD-475, PD-953 screen form until 946 joins):
  // wraps `<input type="number">` inside `.eo-stepper` with a stacked up/down button column
  // (`.eo-stepper-buttons`), replacing inconsistent browser spin controls while keeping native arrow keys,
  // `min`/`max` clamping, decimal-safe stepping, disabled synchronization, and `input`/`change` events.

  const ENHANCED = new WeakSet();
  const STEP_BUTTONS = Object.freeze([
    { direction: 1, chevron: "up", verb: "크게" },
    { direction: -1, chevron: "down", verb: "작게" },
  ]);

  function makeNode(document, tag, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    return el;
  }

  function readNumericAttr(input, attr, fallback) {
    const raw = input.getAttribute(attr);
    if (raw === null || raw === "") return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function decimalPlaces(raw) {
    const text = String(raw);
    const dot = text.indexOf(".");
    return dot < 0 ? 0 : text.length - dot - 1;
  }

  function emitFieldEvents(input) {
    const EventCtor = host.Event;
    for (const type of ["input", "change"]) {
      const ev = typeof EventCtor === "function"
        ? new EventCtor(type, { bubbles: true })
        : { type, bubbles: true, target: input };
      input.dispatchEvent(ev);
    }
  }

  function stepField(input, direction) {
    if (input.disabled || input.readOnly) return false;
    const rawStep = readNumericAttr(input, "step", 1);
    const step = rawStep > 0 ? rawStep : 1;
    const min = readNumericAttr(input, "min", Number.NEGATIVE_INFINITY);
    const max = readNumericAttr(input, "max", Number.POSITIVE_INFINITY);
    const rawCurrent = String(input.value ?? "").trim().replace(",", ".");
    const cleanedCurrent = rawCurrent.replace(/\s*(pt|cm|mm|%)$/i, "");
    const current = rawCurrent === "" ? Number.NaN : (Number.isFinite(Number(input.value)) ? Number(input.value) : Number(cleanedCurrent));
    const origin = Number.isFinite(current)
      ? current
      : (Number.isFinite(min) ? min - direction * step : -direction * step);
    const precision = Math.min(20, Math.max(decimalPlaces(input.getAttribute("step") || "1"), decimalPlaces(input.value)));
    const clamped = Math.min(max, Math.max(min, origin + direction * step));
    const next = Number(clamped.toFixed(precision));
    if (!Number.isFinite(next) || (Number.isFinite(current) && next === current)) return false;
    input.value = String(next);
    emitFieldEvents(input);
    return true;
  }

  function cleanFieldLabel(raw) {
    return String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  }

  function resolveFieldLabel(document, input) {
    const explicit = cleanFieldLabel(input.getAttribute("aria-label"));
    if (explicit) return explicit;
    if (input.id) {
      const label = document.querySelector(`label[for="${input.id}"]`);
      const text = cleanFieldLabel(label?.textContent);
      if (text) return text;
    }
    return cleanFieldLabel(input.title);
  }

  function bindDisabledMirror(input, sync) {
    const protoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "disabled");
    if (protoDesc?.get && protoDesc?.set) {
      Object.defineProperty(input, "disabled", {
        configurable: true,
        get() {
          return protoDesc.get.call(input);
        },
        set(value) {
          protoDesc.set.call(input, value);
          sync();
        },
      });
    }
    if (typeof host.MutationObserver === "function") {
      new host.MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ["disabled"] });
    }
  }

  function nextElement(node) {
    if (node.nextElementSibling !== undefined) return node.nextElementSibling;
    const siblings = node.parentNode?.children;
    if (!siblings) return null;
    const index = Array.prototype.indexOf.call(siblings, node);
    return index >= 0 ? siblings[index + 1] ?? null : null;
  }

  // PD-953 (replace with the shared 946 helper when it merges): WebKit sizes the numeric text with CSS
  // `field-sizing: content`; older engines fall back to a canvas-measured inline width that follows every value
  // assignment, so the unit stays glued to the value at the left of the box.
  function makeWidthSync(document) {
    const view = document.defaultView;
    if (view?.CSS?.supports?.("field-sizing", "content")) return null;
    let ctx = null;
    try {
      ctx = document.createElement("canvas").getContext?.("2d") ?? null;
    } catch {
      ctx = null;
    }
    if (!ctx) return null;
    return (input) => {
      const style = view?.getComputedStyle?.(input);
      if (!style) return;
      const font = style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      ctx.font = font;
      const measured = ctx.measureText(input.value || input.placeholder || "0").width;
      if (!Number.isFinite(measured)) return;
      input.style.width = `${Math.ceil(measured * 2) / 2 + 1}px`;
    };
  }

  function bindValueSync(input, sync) {
    let proto = Object.getPrototypeOf(input);
    let desc = null;
    while (proto && !desc) {
      desc = Object.getOwnPropertyDescriptor(proto, "value");
      proto = Object.getPrototypeOf(proto);
    }
    if (!desc?.get || !desc?.set) return;
    try {
      Object.defineProperty(input, "value", {
        configurable: true,
        get() {
          return desc.get.call(this);
        },
        set(next) {
          desc.set.call(this, next);
          sync();
        },
      });
    } catch {
      /* an engine that refuses the own accessor still keeps the event listeners below */
    }
  }

  function wrapNumberInput(document, input) {
    if (ENHANCED.has(input) || input.closest?.(".eo-stepper") || input.dataset?.nativeNumber === "true") return;
    ENHANCED.add(input);

    const after = nextElement(input);
    const unit = after?.classList?.contains("dialog-unit") ? after : null;
    const frame = makeNode(document, "span", `eo-stepper ${input.className}`.trim());
    input.parentNode.insertBefore(frame, input);
    frame.appendChild(input);
    input.classList.add("eo-stepper-input");
    if (unit) frame.appendChild(unit);
    frame.classList.toggle("has-unit", Boolean(unit));

    const label = resolveFieldLabel(document, input);
    const column = makeNode(document, "span", "eo-stepper-buttons");
    const buttons = STEP_BUTTONS.map(({ direction, chevron, verb }) => {
      const btn = makeNode(document, "button", "eo-stepper-button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.setAttribute("aria-label", `${label} ${verb}`.trim());
      const glyph = makeNode(document, "span", `eo-chevron eo-chevron-${chevron}`);
      glyph.setAttribute("aria-hidden", "true");
      btn.appendChild(glyph);
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault?.();
        input.focus?.();
      });
      btn.addEventListener("click", () => stepField(input, direction));
      column.appendChild(btn);
      return btn;
    });
    frame.appendChild(column);

    const syncWidth = makeWidthSync(document);
    if (syncWidth) {
      bindValueSync(input, () => syncWidth(input));
      input.addEventListener("input", () => syncWidth(input));
      input.addEventListener("change", () => syncWidth(input));
      syncWidth(input);
      document.fonts?.ready?.then?.(() => syncWidth(input)).catch?.(() => {});
    }
    frame.addEventListener("mousedown", (ev) => {
      const target = ev.target;
      if (target === frame || target?.classList?.contains("dialog-unit")) {
        ev.preventDefault?.();
        input.focus?.();
      }
    });

    const syncDisabled = () => {
      const off = Boolean(input.disabled);
      frame.classList.toggle("disabled", off);
      for (const btn of buttons) btn.disabled = off;
    };
    bindDisabledMirror(input, syncDisabled);
    syncDisabled();
  }

  function enhanceNumberFields(document, scope) {
    const targets = Array.from((scope || document).querySelectorAll('input[type="number"], input[data-stepper="true"]'));
    for (const input of targets) wrapNumberInput(document, input);
  }

  host.__CONSORSOFFICE_NUMBER_STEPPER__ = { enhanceNumberFields, enhanceNumberField: wrapNumberInput, stepField };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
