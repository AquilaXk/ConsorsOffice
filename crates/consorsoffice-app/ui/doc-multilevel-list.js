(function (host) {
  "use strict";

  // 홈 ▸ 단락 ▸ 다단계 목록 (새 다단계 목록 정의, PD-487):
  // Configures up to 9 list levels (number style, format pattern `%1.%2.`, starting number,
  // and left indent in mm) with 4 built-in presets, live preview, strict input bounds,
  // 1-step undo, and persistence in `eoWordMeta.multilevelList`.

  const DIALOG = "doc-multilevel-dialog";
  const MAX_LEVELS = 9;
  const MAX_FORMAT_CHARS = 32;
  const MAX_START = 9999;
  const MAX_INDENT_MM = 100;
  const PX_PER_MM = 96 / 25.4;

  const NUM_STYLES = Object.freeze([
    ["decimal", "1, 2, 3, …"],
    ["lower-alpha", "a, b, c, …"],
    ["upper-alpha", "A, B, C, …"],
    ["lower-roman", "i, ii, iii, …"],
    ["upper-roman", "I, II, III, …"],
    ["hangul", "가, 나, 다, …"],
    ["disc", "글머리 기호 (•)"],
    ["circle", "글머리 기호 (◦)"],
    ["square", "글머리 기호 (▪)"],
  ]);
  const STYLE_SET = new Set(NUM_STYLES.map(([v]) => v));
  const BULLET_STYLES = new Set(["disc", "circle", "square"]);

  const PRESETS = Object.freeze({
    "decimal-alpha": {
      label: "1 / a / i",
      levels: [
        { numStyle: "decimal", format: "%1.", start: 1, indentMm: 6 },
        { numStyle: "lower-alpha", format: "%2.", start: 1, indentMm: 12 },
        { numStyle: "lower-roman", format: "%3.", start: 1, indentMm: 18 },
      ],
    },
    legal: {
      label: "1 / 1.1 / 1.1.1",
      levels: [
        { numStyle: "decimal", format: "%1.", start: 1, indentMm: 6 },
        { numStyle: "decimal", format: "%1.%2.", start: 1, indentMm: 12 },
        { numStyle: "decimal", format: "%1.%2.%3.", start: 1, indentMm: 18 },
      ],
    },
    "korean-outline": {
      label: "가 / (1) / a)",
      levels: [
        { numStyle: "hangul", format: "%1.", start: 1, indentMm: 6 },
        { numStyle: "decimal", format: "(%2)", start: 1, indentMm: 12 },
        { numStyle: "lower-alpha", format: "%3)", start: 1, indentMm: 18 },
      ],
    },
    bullet: {
      label: "• / ◦ / ▪",
      levels: [
        { numStyle: "disc", format: "•", start: 1, indentMm: 6 },
        { numStyle: "circle", format: "◦", start: 1, indentMm: 12 },
        { numStyle: "square", format: "▪", start: 1, indentMm: 18 },
      ],
    },
  });

  const HANGUL_CHARS = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하"];

  function defaultLevel(idx) {
    const cycle = PRESETS["decimal-alpha"].levels;
    const base = cycle[idx % cycle.length];
    return {
      numStyle: base.numStyle,
      format: base.format.replace(/%\d/g, "%" + (idx + 1)),
      start: 1,
      indentMm: Math.min(MAX_INDENT_MM, (idx + 1) * 6),
    };
  }

  function buildPresetLevels(presetKey) {
    const spec = PRESETS[presetKey] || PRESETS["decimal-alpha"];
    const out = [];
    for (let i = 0; i < MAX_LEVELS; i += 1) {
      const src = spec.levels[i];
      if (src) {
        out.push({ ...src });
      } else {
        const prev = spec.levels[i % spec.levels.length];
        out.push({
          numStyle: prev.numStyle,
          format: presetKey === "legal" ? Array.from({ length: i + 1 }, (_, k) => "%" + (k + 1)).join(".") + "." : "%" + (i + 1) + ".",
          start: 1,
          indentMm: Math.min(MAX_INDENT_MM, (i + 1) * 6),
        });
      }
    }
    return out;
  }

  function cleanMultilevelDef(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.levels) || raw.levels.length === 0) return null;
    if (raw.levels.length > MAX_LEVELS) return null;
    const levels = [];
    for (let i = 0; i < raw.levels.length; i += 1) {
      const lv = raw.levels[i];
      if (!lv || typeof lv !== "object") return null;
      if (!STYLE_SET.has(lv.numStyle) || typeof lv.format !== "string") return null;
      const numStyle = lv.numStyle;
      const format = lv.format.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_FORMAT_CHARS);
      const start = Number(lv.start);
      const indentMm = Number(lv.indentMm);
      if (!format || !Number.isInteger(start) || start < 1 || start > MAX_START) return null;
      if (!Number.isFinite(indentMm) || indentMm < 0 || indentMm > MAX_INDENT_MM) return null;
      levels.push({ numStyle, format, start, indentMm: Math.round(indentMm * 10) / 10 });
    }
    while (levels.length < MAX_LEVELS) levels.push(defaultLevel(levels.length));
    return { preset: typeof raw.preset === "string" && PRESETS[raw.preset] ? raw.preset : "custom", levels };
  }

  function formatNumber(numStyle, value) {
    const n = Math.max(1, Number(value) || 1);
    if (numStyle === "disc") return "•";
    if (numStyle === "circle") return "◦";
    if (numStyle === "square") return "▪";
    if (numStyle === "lower-alpha") return String.fromCharCode(97 + ((n - 1) % 26));
    if (numStyle === "upper-alpha") return String.fromCharCode(65 + ((n - 1) % 26));
    if (numStyle === "hangul") return HANGUL_CHARS[(n - 1) % HANGUL_CHARS.length];
    if (numStyle === "lower-roman" || numStyle === "upper-roman") {
      const map = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
      let rem = Math.min(3999, n);
      let s = "";
      for (const [v, sym] of map) {
        while (rem >= v) {
          s += sym;
          rem -= v;
        }
      }
      return numStyle === "lower-roman" ? s.toLowerCase() : s;
    }
    return String(n);
  }

  function renderLevelLabel(levels, levelIdx) {
    const lv = levels[levelIdx] || defaultLevel(levelIdx);
    if (BULLET_STYLES.has(lv.numStyle)) return formatNumber(lv.numStyle, 1);
    return lv.format.replace(/%([1-9])/g, (_, d) => {
      const refIdx = Number(d) - 1;
      const target = levels[refIdx] || defaultLevel(refIdx);
      return formatNumber(target.numStyle, target.start);
    });
  }

  function cssListType(numStyle) {
    return numStyle === "hangul" ? "hangul" : numStyle;
  }

  function feedback(env, text) {
    const el = env?.document?.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  }

  function applyMultilevelToEditor(env, def) {
    const clean = cleanMultilevelDef(def);
    if (!clean || !env?.editor || !env?.runs) return { ok: false, error: "다단계 목록 정의 값이 올바르지 않습니다." };
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
    const doc = env.document;
    const root = env.editor;
    const range = env.runs.currentRange();
    const blocks = range ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(root, range) : [];
    const hasTarget = blocks.some((b) => {
      if (b.tagName === "LI") {
        const list = b.parentElement;
        return Boolean(list && (list.tagName === "OL" || list.tagName === "UL"));
      }
      return /^(P|H[1-6]|DIV)$/.test(b.tagName);
    });
    if (blocks.length === 0 || !hasTarget) {
      return { ok: false, error: "다단계 목록을 적용할 문단이 없습니다." };
    }
    const listTag = BULLET_STYLES.has(clean.levels[0].numStyle) ? "ul" : "ol";
    const encoded = JSON.stringify(clean);
    const retagList = (list, tag) => {
      if (list.tagName === tag) return list;
      const next = doc.createElement(tag);
      for (const attr of Array.from(list.attributes || [])) next.setAttribute(attr.name, attr.value);
      while (list.firstChild) next.appendChild(list.firstChild);
      list.parentNode?.insertBefore(next, list);
      list.remove();
      return next;
    };
    const listDepth = (list) => {
      let depth = 0;
      for (let p = list.parentElement; p && p !== root; p = p.parentElement) {
        if (p.tagName === "OL" || p.tagName === "UL") depth += 1;
      }
      return depth;
    };

    env.runs.withUndo(() => {
      if (meta) {
        const settings = meta.readWordMeta(root.dataset.eoWordMeta);
        settings.multilevelList = clean;
        const packed = meta.packWordMeta(settings);
        if (packed) root.dataset.eoWordMeta = packed;
      }
      const listNodes = new Set();
      for (const b of blocks) {
        const list = b.tagName === "LI" ? b.parentElement : null;
        if (list && (list.tagName === "OL" || list.tagName === "UL")) listNodes.add(list);
      }
      if (listNodes.size === 0 && blocks.length > 0) {
        const list = doc.createElement(listTag);
        list.dataset.eoMlDef = encoded;
        list.style.listStyleType = cssListType(clean.levels[0].numStyle);
        if (listTag === "ol" && clean.levels[0].start > 1) list.setAttribute("start", String(clean.levels[0].start));
        const first = blocks.find((blk) => /^(P|H[1-6]|DIV)$/.test(blk.tagName));
        if (!first) return { changed: false };
        first.parentNode?.insertBefore(list, first);
        for (const blk of blocks) {
          if (!/^(P|H[1-6]|DIV)$/.test(blk.tagName)) continue;
          const li = doc.createElement("li");
          li.dataset.eoMlLevel = "0";
          li.dataset.eoMlMarker = renderLevelLabel(clean.levels, 0);
          li.style.listStyleType = cssListType(clean.levels[0].numStyle);
          li.style.paddingLeft = Math.round(clean.levels[0].indentMm * PX_PER_MM) + "px";
          while (blk.firstChild) li.appendChild(blk.firstChild);
          if (!li.firstChild) li.appendChild(doc.createElement("br"));
          list.appendChild(li);
          blk.remove();
        }
        listNodes.add(list);
      } else {
        for (const original of listNodes) {
          const depth = listDepth(original);
          const listLvIdx = Math.min(MAX_LEVELS - 1, depth);
          const listStyle = clean.levels[listLvIdx];
          const targetTag = BULLET_STYLES.has(listStyle.numStyle) ? "ul" : "ol";
          const list = retagList(original, targetTag);
          delete list.dataset.eoList;
          if (list.classList?.remove) list.classList.remove("eo-task-list");
          list.dataset.eoMlDef = encoded;
          list.style.listStyleType = cssListType(listStyle.numStyle);
          if (list.tagName === "OL") {
            if (listStyle.start > 1) list.setAttribute("start", String(listStyle.start));
            else list.removeAttribute("start");
          } else {
            list.removeAttribute("start");
          }
          for (const li of Array.from(list.children || []).filter((c) => c.tagName === "LI")) {
            const attrLevel = Math.max(0, Number.parseInt(li.dataset.eoListLevel || "0", 10) || 0);
            const lvIdx = Math.min(MAX_LEVELS - 1, depth + attrLevel);
            const lv = clean.levels[lvIdx];
            delete li.dataset.eoChecked;
            li.dataset.eoMlLevel = String(lvIdx);
            li.dataset.eoMlMarker = renderLevelLabel(clean.levels, lvIdx);
            li.style.listStyleType = cssListType(lv.numStyle);
            li.style.paddingLeft = Math.round(lv.indentMm * PX_PER_MM) + "px";
          }
        }
      }
      return { changed: true };
    });
    host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    return { ok: true, def: clean };
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let draft = { preset: "decimal-alpha", levels: buildPresetLevels("decimal-alpha") };
    let activeLevel = 0;
    let syncing = false;

    function syncPreview() {
      const box = byId("doc-ml-preview");
      if (!box) return;
      const lines = [0, 1, 2].map((idx) => {
        const pad = "  ".repeat(idx);
        return `${pad}${renderLevelLabel(draft.levels, idx)} 수준 ${idx + 1}`;
      });
      box.textContent = lines.join(" / ");
    }

    function loadLevelFields(idx) {
      activeLevel = Math.max(0, Math.min(MAX_LEVELS - 1, idx));
      const lv = draft.levels[activeLevel] || defaultLevel(activeLevel);
      syncing = true;
      try {
        kit.setSelect("doc-ml-level", String(activeLevel + 1));
        kit.setSelect("doc-ml-style", lv.numStyle);
        kit.setVal("doc-ml-format", lv.format);
        kit.setVal("doc-ml-start", String(lv.start));
        kit.setVal("doc-ml-indent", String(lv.indentMm));
      } finally {
        syncing = false;
      }
      syncPreview();
    }

    function commitLevelFields() {
      const numStyle = kit.val("doc-ml-style");
      const format = kit.val("doc-ml-format").trim();
      const start = Math.round(Number(kit.val("doc-ml-start")));
      const indentMm = Number(kit.val("doc-ml-indent"));
      if (!format || format.length > MAX_FORMAT_CHARS) return "번호 서식은 1~32자로 입력하세요.";
      if (!Number.isInteger(start) || start < 1 || start > MAX_START) return "시작 번호는 1~9999 사이의 정수여야 합니다.";
      if (!Number.isFinite(indentMm) || indentMm < 0 || indentMm > MAX_INDENT_MM) return "맞춤 들여쓰기는 0~100 mm 사이여야 합니다.";
      draft.levels[activeLevel] = {
        numStyle: STYLE_SET.has(numStyle) ? numStyle : "decimal",
        format,
        start,
        indentMm: Math.round(indentMm * 10) / 10,
      };
      syncPreview();
      return "";
    }

    byId("doc-ml-preset")?.addEventListener("change", () => {
      if (syncing) return;
      const key = kit.val("doc-ml-preset");
      if (PRESETS[key]) {
        draft = { preset: key, levels: buildPresetLevels(key) };
        loadLevelFields(activeLevel);
        kit.note("doc-ml-status", "");
      }
    });
    byId("doc-ml-level")?.addEventListener("change", () => {
      if (syncing) return;
      const err = commitLevelFields();
      if (err) {
        kit.note("doc-ml-status", err);
        syncing = true;
        try {
          kit.setSelect("doc-ml-level", String(activeLevel + 1));
        } finally {
          syncing = false;
        }
        return;
      }
      kit.note("doc-ml-status", "");
      loadLevelFields((Number(kit.val("doc-ml-level")) || 1) - 1);
    });
    for (const id of ["doc-ml-style", "doc-ml-format", "doc-ml-start", "doc-ml-indent"]) {
      byId(id)?.addEventListener("change", () => {
        if (syncing) return;
        draft.preset = "custom";
        kit.note("doc-ml-status", commitLevelFields());
      });
    }
    byId("btn-doc-ml-ok")?.addEventListener("click", () => {
      const err = commitLevelFields();
      if (err) return kit.note("doc-ml-status", err);
      const res = applyMultilevelToEditor(env, draft);
      if (!res.ok) return kit.note("doc-ml-status", res.error);
      kit.closeDialog(DIALOG);
      feedback(env, "다단계 목록 정의 적용 완료");
    });

    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("para-multilevel-list", (e) => {
      env = e;
      const saved = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(e.editor?.dataset?.eoWordMeta)?.multilevelList;
      draft = saved ? { preset: saved.preset, levels: saved.levels.map((l) => ({ ...l })) } : { preset: "decimal-alpha", levels: buildPresetLevels("decimal-alpha") };
      syncing = true;
      try {
        kit.setSelect("doc-ml-preset", PRESETS[draft.preset] ? draft.preset : "decimal-alpha");
      } finally {
        syncing = false;
      }
      loadLevelFields(0);
      kit.note("doc-ml-status", "");
      kit.openDialog(DIALOG);
    });
  }

  let installed = false;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("para-multilevel-list", (env) => {
    if (!installed) {
      installed = true;
      install(env);
    }
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run("para-multilevel-list", env);
  });

  host.__CONSORSOFFICE_DOC_MULTILEVEL__ = {
    PRESETS,
    NUM_STYLES,
    cleanMultilevelDef,
    buildPresetLevels,
    renderLevelLabel,
    applyMultilevelToEditor,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
