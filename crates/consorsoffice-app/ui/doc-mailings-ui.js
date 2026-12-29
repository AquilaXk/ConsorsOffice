(function (host) {
  "use strict";

  // Document Mailings tools (`편지 ▸ 만들기 ▸ 봉투·레이블`, `필드 작성 및 삽입 ▸ 주소 블록·인사말·규칙·필드 일치`, `PD-471`).
  // Integrates with `doc-mailmerge-data.js` (`evalMailRules`, `shouldSkipRecord`) and `#doc-mailmerge-dialog`.

  const STORAGE_KEY = "consorsoffice.doc.mailings.settings.v1";

  const ENVELOPE_SIZES = Object.freeze([
    { id: "dl", name: "DL (110×220mm)", widthMm: 220, heightMm: 110 },
    { id: "c5", name: "C5 (162×229mm)", widthMm: 229, heightMm: 162 },
    { id: "b5", name: "B5 (176×250mm)", widthMm: 250, heightMm: 176 },
    { id: "com10", name: "표준 봉투 #10 (105×241mm)", widthMm: 241, heightMm: 105 },
    { id: "kr3", name: "장3호 (120×235mm)", widthMm: 235, heightMm: 120 },
  ]);

  const LABEL_PRESETS = Object.freeze([
    { id: "2x5", name: "폼텍 10칸 (2×5)", rows: 5, cols: 2 },
    { id: "2x7", name: "폼텍 14칸 (2×7)", rows: 7, cols: 2 },
    { id: "3x7", name: "Avery 21칸 (3×7)", rows: 7, cols: 3 },
    { id: "3x8", name: "폼텍 24칸 (3×8)", rows: 8, cols: 3 },
  ]);

  const CUSTOM_LABEL_DEFAULTS = Object.freeze({
    rows: 5,
    cols: 2,
    widthMm: 90,
    heightMm: 40,
    marginMm: 10,
  });

  const CUSTOM_LABEL_LIMITS = Object.freeze({
    rows: [1, 20],
    cols: [1, 10],
    widthMm: [10, 210],
    heightMm: [10, 297],
    marginMm: [0, 50],
  });

  const ENVELOPE_SIZE_IDS = new Set(ENVELOPE_SIZES.map((s) => s.id));
  const LABEL_PRESET_IDS = new Set(LABEL_PRESETS.map((p) => p.id));
  const RULE_KINDS = new Set(["if", "next", "skipif", "ask", "fill", "mergerec", "mergeseq", "setbookmark"]);
  const RULE_OPS = new Set(["==", "!=", "empty", "notEmpty", "contains"]);
  const GREETING_PREFIXES = new Set(["친애하는", "안녕하세요,", ""]);
  const GREETING_SUFFIXES = new Set(["님께,", " 귀하", ","]);
  const DOCUMENT_TYPES = new Set(["letter", "email", "envelope", "label", "directory"]);

  const feedback = (document, text) => {
    const el = document?.getElementById?.("status-command-feedback");
    if (el) el.textContent = text;
  };

  const clampText = (value, max, fallback = "") => {
    if (value === undefined || value === null) return fallback;
    return String(value).slice(0, max);
  };

  const intIn = (value, [lo, hi], fallback) => {
    const raw = String(value ?? "").trim();
    if (!/^\d+$/.test(raw)) return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback;
  };

  const numberIn = (value, [lo, hi], fallback) => {
    const raw = String(value ?? "").trim();
    if (raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < lo || n > hi) return fallback;
    return Math.round(n * 10) / 10;
  };

  function sanitizeCustomLabel(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      rows: intIn(src.rows, CUSTOM_LABEL_LIMITS.rows, CUSTOM_LABEL_DEFAULTS.rows),
      cols: intIn(src.cols, CUSTOM_LABEL_LIMITS.cols, CUSTOM_LABEL_DEFAULTS.cols),
      widthMm: numberIn(src.widthMm, CUSTOM_LABEL_LIMITS.widthMm, CUSTOM_LABEL_DEFAULTS.widthMm),
      heightMm: numberIn(src.heightMm, CUSTOM_LABEL_LIMITS.heightMm, CUSTOM_LABEL_DEFAULTS.heightMm),
      marginMm: numberIn(src.marginMm, CUSTOM_LABEL_LIMITS.marginMm, CUSTOM_LABEL_DEFAULTS.marginMm),
    };
  }

  function defaultSettings() {
    return {
      envelope: { to: "", from: "", size: "dl", omitFrom: false },
      label: { text: "", preset: "2x5", custom: { ...CUSTOM_LABEL_DEFAULTS } },
      addressBlock: {
        includeName: true,
        includeOrg: true,
        includeAddr: true,
        mapName: "성명",
        mapOrg: "기관명",
        mapAddr: "주소",
        mapZip: "우편번호",
      },
      greeting: { prefix: "친애하는", field: "성명", suffix: "님께,", fallback: "고객님께," },
      rule: {
        kind: "if",
        field: "성명",
        op: "==",
        compare: "",
        trueText: "",
        falseText: "",
        bookmark: "책갈피1",
        prompt: "값을 입력하세요",
        askDefault: "",
        bookmarkText: "",
        format: "",
      },
      mailMerge: { documentType: "letter" },
    };
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const defaults = defaultSettings();
    const env = src.envelope && typeof src.envelope === "object" ? src.envelope : {};
    const label = src.label && typeof src.label === "object" ? src.label : {};
    const addr = src.addressBlock && typeof src.addressBlock === "object" ? src.addressBlock : {};
    const greet = src.greeting && typeof src.greeting === "object" ? src.greeting : {};
    const rule = src.rule && typeof src.rule === "object" ? src.rule : {};
    const mm = src.mailMerge && typeof src.mailMerge === "object" ? src.mailMerge : {};
    return {
      envelope: {
        to: clampText(env.to, 256),
        from: clampText(env.from, 256),
        size: ENVELOPE_SIZE_IDS.has(env.size) ? env.size : defaults.envelope.size,
        omitFrom: env.omitFrom === true,
      },
      label: {
        text: clampText(label.text, 256),
        preset: LABEL_PRESET_IDS.has(label.preset) || label.preset === "custom" ? label.preset : defaults.label.preset,
        custom: sanitizeCustomLabel(label.custom),
      },
      addressBlock: {
        includeName: addr.includeName !== false,
        includeOrg: addr.includeOrg !== false,
        includeAddr: addr.includeAddr !== false,
        mapName: clampText(addr.mapName, 64) || defaults.addressBlock.mapName,
        mapOrg: clampText(addr.mapOrg, 64) || defaults.addressBlock.mapOrg,
        mapAddr: clampText(addr.mapAddr, 64) || defaults.addressBlock.mapAddr,
        mapZip: clampText(addr.mapZip, 64) || defaults.addressBlock.mapZip,
      },
      greeting: {
        prefix: GREETING_PREFIXES.has(greet.prefix) ? greet.prefix : defaults.greeting.prefix,
        field: clampText(greet.field, 64) || defaults.greeting.field,
        suffix: GREETING_SUFFIXES.has(greet.suffix) ? greet.suffix : defaults.greeting.suffix,
        fallback: clampText(greet.fallback, 64) || defaults.greeting.fallback,
      },
      rule: {
        kind: RULE_KINDS.has(rule.kind) ? rule.kind : defaults.rule.kind,
        field: clampText(rule.field, 64) || defaults.rule.field,
        op: RULE_OPS.has(rule.op) ? rule.op : defaults.rule.op,
        compare: clampText(rule.compare, 128),
        trueText: clampText(rule.trueText, 128),
        falseText: clampText(rule.falseText, 128),
        bookmark: clampText(rule.bookmark, 64) || defaults.rule.bookmark,
        prompt: clampText(rule.prompt, 128) || defaults.rule.prompt,
        askDefault: clampText(rule.askDefault, 128),
        bookmarkText: clampText(rule.bookmarkText, 256),
        format: clampText(rule.format, 16),
      },
      mailMerge: {
        documentType: DOCUMENT_TYPES.has(mm.documentType) ? mm.documentType : defaults.mailMerge.documentType,
      },
    };
  }

  let sessionSettings = null;

  function readSettings() {
    let raw = null;
    try {
      const stored = host.localStorage?.getItem?.(STORAGE_KEY);
      if (stored) raw = JSON.parse(stored);
    } catch {
      raw = null;
    }
    if (!raw) raw = sessionSettings;
    const normalized = normalizeSettings(raw);
    sessionSettings = normalized;
    return normalizeSettings(normalized);
  }

  function writeSettings(patch) {
    const current = readSettings();
    const next = { ...current, ...(patch && typeof patch === "object" ? patch : {}) };
    const normalized = normalizeSettings(next);
    sessionSettings = normalized;
    try {
      host.localStorage?.setItem?.(STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Blocked storage keeps the settings for this session.
    }
    return normalizeSettings(normalized);
  }

  function resolveLabelSpec(presetId, custom) {
    if (presetId === "custom") {
      const c = sanitizeCustomLabel(custom);
      return {
        id: "custom",
        name: "사용자 지정 (" + c.cols + "×" + c.rows + ")",
        rows: c.rows,
        cols: c.cols,
        widthMm: c.widthMm,
        heightMm: c.heightMm,
        marginMm: c.marginMm,
        custom: true,
      };
    }
    return LABEL_PRESETS.find((p) => p.id === presetId) || LABEL_PRESETS[0];
  }

  function insertTextBlock(env, lines) {
    const editor = env.editor;
    const document = env.document;
    if (!editor) return false;
    const clean = lines.map((l) => String(l ?? "")).filter((l) => l !== "");
    if (clean.length === 0) return false;
    env.runs.withUndo(() => {
      const range = env.runs.currentRange?.();
      const blocks = range ? host.__CONSORSOFFICE_DOC_RUNS__?.blocksInRange?.(editor, range) : [];
      const anchor = blocks?.[blocks.length - 1] || null;
      let cursor = anchor && anchor.parentNode === editor ? anchor : null;
      for (const text of clean) {
        const p = document.createElement("p");
        p.textContent = text;
        if (cursor) {
          editor.insertBefore(p, cursor.nextSibling);
          cursor = p;
        } else {
          editor.appendChild(p);
        }
      }
      return { changed: true };
    });
    return true;
  }

  function buildEnvelopeElement(document, data) {
    const preset = ENVELOPE_SIZES.find((s) => s.id === data?.sizeId) || ENVELOPE_SIZES[0];
    const box = document.createElement("div");
    box.className = "eo-envelope-block";
    box.dataset.eoEnvelopeSize = preset.id;
    const fromText = String(data?.fromText ?? "").trim();
    const toText = String(data?.toText ?? "").trim();
    if (!data?.omitFrom && fromText) {
      const fromP = document.createElement("p");
      fromP.className = "eo-envelope-from";
      fromP.textContent = fromText;
      box.appendChild(fromP);
    }
    const toP = document.createElement("p");
    toP.className = "eo-envelope-to";
    toP.textContent = toText || "{{성명}}";
    box.appendChild(toP);
    return { box, preset };
  }

  function insertEnvelope(env, toText, fromText, sizeId, options = {}) {
    const editor = env.editor;
    const document = env.document;
    if (!editor) return false;
    const { box, preset } = buildEnvelopeElement(document, { toText, fromText, sizeId, omitFrom: options.omitFrom });
    env.runs.withUndo(() => {
      const firstBody = editor.firstElementChild;
      if (firstBody) {
        firstBody.dataset.eoBreak = "page";
        editor.insertBefore(box, firstBody);
      } else {
        editor.appendChild(box);
      }
      return { changed: true };
    });
    feedback(document, "봉투 추가 완료 (" + preset.name + ")");
    return true;
  }

  function buildLabelSheetElement(document, text, spec) {
    const body = String(text ?? "").trim() || "{{성명}}";
    const table = document.createElement("table");
    table.className = "eo-label-sheet";
    table.dataset.eoLabelPreset = spec.id;
    if (spec.custom) {
      table.dataset.eoLabelRows = String(spec.rows);
      table.dataset.eoLabelCols = String(spec.cols);
      table.dataset.eoLabelWidthMm = String(spec.widthMm);
      table.dataset.eoLabelHeightMm = String(spec.heightMm);
      table.dataset.eoLabelMarginMm = String(spec.marginMm);
      table.style.width = spec.cols * spec.widthMm + "mm";
      const colgroup = document.createElement("colgroup");
      for (let c = 0; c < spec.cols; c += 1) {
        const col = document.createElement("col");
        col.style.width = spec.widthMm + "mm";
        colgroup.appendChild(col);
      }
      table.appendChild(colgroup);
    }
    const tbody = document.createElement("tbody");
    for (let r = 0; r < spec.rows; r += 1) {
      const tr = document.createElement("tr");
      for (let c = 0; c < spec.cols; c += 1) {
        const td = document.createElement("td");
        if (spec.custom) td.style.height = spec.heightMm + "mm";
        const p = document.createElement("p");
        p.textContent = body;
        td.appendChild(p);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function insertLabels(env, text, presetId, custom) {
    const editor = env.editor;
    const document = env.document;
    if (!editor) return false;
    const spec = resolveLabelSpec(presetId, custom);
    const table = buildLabelSheetElement(document, text, spec);
    env.runs.withUndo(() => {
      editor.appendChild(table);
      return { changed: true };
    });
    feedback(document, "레이블 삽입 완료 (" + spec.name + ")");
    return true;
  }

  const cleanRulePart = (v) => String(v ?? "").replace(/[|{}]/g, "");

  async function printMailingsNode(document, node, paper) {
    const printApi = host.__CONSORSOFFICE_OFFICE_PRINT__;
    if (typeof printApi?.printFlow !== "function") return false;
    try {
      return (await printApi.printFlow([node], paper)) !== false;
    } catch {
      return false;
    }
  }

  // ---- 봉투 및 레이블 대화상자 (`#doc-envelope-label-dialog`)

  function installEnvelopeLabelDialog(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;
    let activeTab = "envelope";

    kit.fillOptions("doc-env-size", ENVELOPE_SIZES.map((item) => [item.id, item.name]));
    kit.fillOptions("doc-lbl-preset", [
      ...LABEL_PRESETS.map((item) => [item.id, item.name]),
      ["custom", "사용자 지정…"],
    ]);

    const syncCustomVisibility = () => {
      const fields = document.getElementById("doc-lbl-custom-fields");
      if (fields) fields.hidden = kit.val("doc-lbl-preset") !== "custom";
    };

    const loadForm = () => {
      const settings = readSettings();
      kit.setVal("doc-env-to", settings.envelope.to);
      kit.setVal("doc-env-from", settings.envelope.from);
      kit.setSelect("doc-env-size", settings.envelope.size);
      kit.setChecked("doc-env-omit-from", settings.envelope.omitFrom);
      kit.setVal("doc-lbl-text", settings.label.text);
      kit.setSelect("doc-lbl-preset", settings.label.preset);
      kit.setVal("doc-lbl-custom-rows", String(settings.label.custom.rows));
      kit.setVal("doc-lbl-custom-cols", String(settings.label.custom.cols));
      kit.setVal("doc-lbl-custom-width", String(settings.label.custom.widthMm));
      kit.setVal("doc-lbl-custom-height", String(settings.label.custom.heightMm));
      kit.setVal("doc-lbl-custom-margin", String(settings.label.custom.marginMm));
      syncCustomVisibility();
    };

    const saveEnvelopeForm = () => {
      const current = readSettings();
      writeSettings({
        envelope: {
          to: kit.val("doc-env-to"),
          from: kit.val("doc-env-from"),
          size: kit.val("doc-env-size") || current.envelope.size,
          omitFrom: kit.checked("doc-env-omit-from"),
        },
      });
    };

    const saveLabelForm = (preset, custom) => {
      const current = readSettings();
      writeSettings({
        label: {
          text: kit.val("doc-lbl-text"),
          preset: preset || current.label.preset,
          custom: custom || current.label.custom,
        },
      });
    };

    const readCustomForm = () => {
      const bounds = CUSTOM_LABEL_LIMITS;
      const fields = {
        rows: ["doc-lbl-custom-rows", "행 수", bounds.rows],
        cols: ["doc-lbl-custom-cols", "열 수", bounds.cols],
        widthMm: ["doc-lbl-custom-width", "레이블 너비", bounds.widthMm],
        heightMm: ["doc-lbl-custom-height", "레이블 높이", bounds.heightMm],
        marginMm: ["doc-lbl-custom-margin", "여백", bounds.marginMm],
      };
      const out = {};
      for (const [key, [id, label, [lo, hi]]] of Object.entries(fields)) {
        const raw = String(kit.val(id) ?? "").trim();
        const numeric = key === "rows" || key === "cols" ? /^\d+$/.test(raw) : raw !== "";
        const n = Number(raw);
        if (!numeric || !Number.isFinite(n) || n < lo || n > hi) {
          return { ok: false, error: label + "은(는) " + lo + "~" + hi + " 범위여야 합니다." };
        }
        out[key] = key === "rows" || key === "cols" ? Math.trunc(n) : Math.round(n * 10) / 10;
      }
      return { ok: true, custom: out };
    };

    const switchTab = (tab) => {
      activeTab = tab === "label" ? "label" : "envelope";
      for (const btn of document.querySelectorAll("#doc-envelope-label-dialog .dialog-tab")) {
        const on = btn.dataset.tab === activeTab;
        btn.classList.toggle("active", on);
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
      const envPane = document.getElementById("doc-env-pane");
      const lblPane = document.getElementById("doc-lbl-pane");
      if (envPane) envPane.hidden = activeTab !== "envelope";
      if (lblPane) lblPane.hidden = activeTab !== "label";
    };

    for (const btn of document.querySelectorAll("#doc-envelope-label-dialog .dialog-tab")) {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    }
    document.getElementById("doc-lbl-preset")?.addEventListener("change", syncCustomVisibility);

    document.getElementById("btn-doc-env-lbl-ok")?.addEventListener("click", () => {
      if (activeTab === "envelope") {
        insertEnvelope(env, kit.val("doc-env-to"), kit.val("doc-env-from"), kit.val("doc-env-size"), {
          omitFrom: kit.checked("doc-env-omit-from"),
        });
        saveEnvelopeForm();
      } else {
        const presetId = kit.val("doc-lbl-preset") || "2x5";
        let custom = null;
        if (presetId === "custom") {
          const parsed = readCustomForm();
          if (!parsed.ok) {
            kit.note("doc-env-lbl-status", parsed.error);
            return;
          }
          custom = parsed.custom;
        }
        insertLabels(env, kit.val("doc-lbl-text"), presetId, custom);
        saveLabelForm(presetId, custom);
      }
      kit.closeDialog("doc-envelope-label-dialog");
    });

    document.getElementById("btn-doc-env-lbl-print")?.addEventListener("click", async () => {
      kit.note("doc-env-lbl-status", "");
      if (activeTab === "envelope") {
        const { box, preset } = buildEnvelopeElement(document, {
          toText: kit.val("doc-env-to"),
          fromText: kit.val("doc-env-from"),
          sizeId: kit.val("doc-env-size"),
          omitFrom: kit.checked("doc-env-omit-from"),
        });
        const ok = await printMailingsNode(document, box, { widthMm: preset.widthMm, heightMm: preset.heightMm, marginMm: 10 });
        if (!ok) {
          kit.note("doc-env-lbl-status", "인쇄를 시작하지 못했습니다");
          return;
        }
        saveEnvelopeForm();
        kit.closeDialog("doc-envelope-label-dialog");
        feedback(document, "봉투 인쇄 준비 완료 (" + preset.name + ")");
      } else {
        const presetId = kit.val("doc-lbl-preset") || "2x5";
        let custom = null;
        if (presetId === "custom") {
          const parsed = readCustomForm();
          if (!parsed.ok) {
            kit.note("doc-env-lbl-status", parsed.error);
            return;
          }
          custom = parsed.custom;
        }
        const spec = resolveLabelSpec(presetId, custom);
        const table = buildLabelSheetElement(document, kit.val("doc-lbl-text"), spec);
        const ok = await printMailingsNode(document, table, { widthMm: 210, heightMm: 297, marginMm: spec.custom ? spec.marginMm : 10 });
        if (!ok) {
          kit.note("doc-env-lbl-status", "인쇄를 시작하지 못했습니다");
          return;
        }
        saveLabelForm(presetId, custom);
        kit.closeDialog("doc-envelope-label-dialog");
        feedback(document, "레이블 인쇄 준비 완료 (" + spec.name + ")");
      }
    });

    return (e, initialTab) => {
      env = e;
      loadForm();
      kit.note("doc-env-lbl-status", "");
      switchTab(initialTab || "envelope");
      kit.openDialog("doc-envelope-label-dialog");
    };
  }

  // ---- 주소 블록 · 필드 일치 (`#doc-address-block-dialog`)

  function installAddressBlockDialog(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    const loadForm = () => {
      const settings = readSettings().addressBlock;
      kit.setChecked("doc-addr-inc-name", settings.includeName);
      kit.setChecked("doc-addr-inc-org", settings.includeOrg);
      kit.setChecked("doc-addr-inc-addr", settings.includeAddr);
      kit.setVal("doc-addr-map-name", settings.mapName);
      kit.setVal("doc-addr-map-org", settings.mapOrg);
      kit.setVal("doc-addr-map-addr", settings.mapAddr);
      kit.setVal("doc-addr-map-zip", settings.mapZip);
    };

    const buildLines = () => {
      const lines = [];
      const fName = kit.val("doc-addr-map-name").trim() || "성명";
      const fOrg = kit.val("doc-addr-map-org").trim() || "기관명";
      const fAddr = kit.val("doc-addr-map-addr").trim() || "주소";
      const fZip = kit.val("doc-addr-map-zip").trim() || "우편번호";
      if (kit.checked("doc-addr-inc-name")) lines.push("{{" + fName + "}}");
      if (kit.checked("doc-addr-inc-org")) lines.push("{{" + fOrg + "}}");
      if (kit.checked("doc-addr-inc-addr")) lines.push("{{" + fAddr + "}} ({{" + fZip + "}})");
      return lines;
    };

    const syncPreview = () => {
      const prev = document.getElementById("doc-addr-preview");
      if (prev) prev.textContent = buildLines().join(" / ");
    };

    const saveForm = () => {
      writeSettings({
        addressBlock: {
          includeName: kit.checked("doc-addr-inc-name"),
          includeOrg: kit.checked("doc-addr-inc-org"),
          includeAddr: kit.checked("doc-addr-inc-addr"),
          mapName: kit.val("doc-addr-map-name"),
          mapOrg: kit.val("doc-addr-map-org"),
          mapAddr: kit.val("doc-addr-map-addr"),
          mapZip: kit.val("doc-addr-map-zip"),
        },
      });
    };

    for (const id of [
      "doc-addr-inc-name", "doc-addr-inc-org", "doc-addr-inc-addr",
      "doc-addr-map-name", "doc-addr-map-org", "doc-addr-map-addr", "doc-addr-map-zip",
    ]) {
      document.getElementById(id)?.addEventListener("input", syncPreview);
      document.getElementById(id)?.addEventListener("change", syncPreview);
    }

    document.getElementById("btn-doc-addr-ok")?.addEventListener("click", () => {
      const lines = buildLines();
      if (lines.length === 0) {
        kit.note("doc-addr-status", "포함할 항목을 하나 이상 선택합니다");
        return;
      }
      insertTextBlock(env, lines);
      saveForm();
      kit.closeDialog("doc-address-block-dialog");
      feedback(document, "주소 블록 삽입 완료");
    });

    return (e) => {
      env = e;
      loadForm();
      kit.note("doc-addr-status", "");
      syncPreview();
      kit.openDialog("doc-address-block-dialog");
    };
  }

  // ---- 인사말 (`#doc-greeting-dialog`)

  function installGreetingDialog(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    const loadForm = () => {
      const settings = readSettings().greeting;
      kit.setSelect("doc-greet-prefix", settings.prefix);
      kit.setVal("doc-greet-field", settings.field);
      kit.setSelect("doc-greet-suffix", settings.suffix);
      kit.setVal("doc-greet-fallback", settings.fallback);
    };

    document.getElementById("btn-doc-greeting-ok")?.addEventListener("click", () => {
      const pre = cleanRulePart(kit.val("doc-greet-prefix"));
      const fld = cleanRulePart(kit.val("doc-greet-field")).trim() || "성명";
      const suf = cleanRulePart(kit.val("doc-greet-suffix"));
      const fallback = cleanRulePart(kit.val("doc-greet-fallback")).trim() || "고객님께,";
      const token = `{{GREETING:${pre}|${fld}|${suf}|${fallback}}}`;
      insertTextBlock(env, [token]);
      writeSettings({
        greeting: {
          prefix: kit.val("doc-greet-prefix"),
          field: kit.val("doc-greet-field"),
          suffix: kit.val("doc-greet-suffix"),
          fallback: kit.val("doc-greet-fallback"),
        },
      });
      kit.closeDialog("doc-greeting-dialog");
      feedback(document, "인사말 삽입 완료");
    });

    return (e) => {
      env = e;
      loadForm();
      kit.openDialog("doc-greeting-dialog");
    };
  }

  // ---- 규칙 (`#doc-mail-rules-dialog`)

  function installRulesDialog(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    const rowIds = {
      field: "doc-rule-field-row",
      op: "doc-rule-op-row",
      compare: "doc-rule-compare-row",
      trueText: "doc-rule-true-row",
      falseText: "doc-rule-false-row",
      bookmark: "doc-rule-bookmark-row",
      prompt: "doc-rule-prompt-row",
      askDefault: "doc-rule-default-row",
      bookmarkText: "doc-rule-bookmark-text-row",
      format: "doc-rule-format-row",
    };
    const showRows = (visible) => {
      for (const [key, id] of Object.entries(rowIds)) {
        const row = document.getElementById(id);
        if (row) row.hidden = !visible.includes(key);
      }
    };
    const syncRuleRows = () => {
      const kind = kit.val("doc-rule-kind") || "if";
      if (kind === "if") showRows(["field", "op", "compare", "trueText", "falseText"]);
      else if (kind === "skipif") showRows(["field", "op", "compare"]);
      else if (kind === "ask") showRows(["bookmark", "prompt", "askDefault"]);
      else if (kind === "fill") showRows(["prompt", "askDefault"]);
      else if (kind === "mergerec" || kind === "mergeseq") showRows(["format"]);
      else if (kind === "setbookmark") showRows(["bookmark", "bookmarkText"]);
      else showRows([]);
    };

    const loadForm = () => {
      const settings = readSettings().rule;
      kit.setSelect("doc-rule-kind", settings.kind);
      kit.setVal("doc-rule-field", settings.field);
      kit.setSelect("doc-rule-op", settings.op);
      kit.setVal("doc-rule-compare", settings.compare);
      kit.setVal("doc-rule-true", settings.trueText);
      kit.setVal("doc-rule-false", settings.falseText);
      kit.setVal("doc-rule-bookmark", settings.bookmark);
      kit.setVal("doc-rule-prompt", settings.prompt);
      kit.setVal("doc-rule-ask-default", settings.askDefault);
      kit.setVal("doc-rule-bookmark-text", settings.bookmarkText);
      kit.setVal("doc-rule-format", settings.format);
      syncRuleRows();
    };

    const saveForm = () => {
      writeSettings({
        rule: {
          kind: kit.val("doc-rule-kind") || "if",
          field: kit.val("doc-rule-field"),
          op: kit.val("doc-rule-op") || "==",
          compare: kit.val("doc-rule-compare"),
          trueText: kit.val("doc-rule-true"),
          falseText: kit.val("doc-rule-false"),
          bookmark: kit.val("doc-rule-bookmark"),
          prompt: kit.val("doc-rule-prompt"),
          askDefault: kit.val("doc-rule-ask-default"),
          bookmarkText: kit.val("doc-rule-bookmark-text"),
          format: kit.val("doc-rule-format"),
        },
      });
    };

    document.getElementById("doc-rule-kind")?.addEventListener("change", syncRuleRows);

    document.getElementById("btn-doc-mail-rule-ok")?.addEventListener("click", () => {
      const kind = kit.val("doc-rule-kind") || "if";
      const fld = cleanRulePart(kit.val("doc-rule-field")).trim() || "성명";
      const op = cleanRulePart(kit.val("doc-rule-op")) || "==";
      const cmp = cleanRulePart(kit.val("doc-rule-compare"));
      const tTxt = cleanRulePart(kit.val("doc-rule-true"));
      const fTxt = cleanRulePart(kit.val("doc-rule-false"));
      const bookmark = cleanRulePart(kit.val("doc-rule-bookmark")).trim() || "책갈피1";
      const prompt = cleanRulePart(kit.val("doc-rule-prompt")).trim() || "값을 입력하세요";
      const askDefault = cleanRulePart(kit.val("doc-rule-ask-default"));
      const bookmarkText = cleanRulePart(kit.val("doc-rule-bookmark-text"));
      const format = cleanRulePart(kit.val("doc-rule-format")).trim();
      let token = "{{NEXT}}";
      if (kind === "if") token = `{{IF:${fld}|${op}|${cmp}|${tTxt}|${fTxt}}}`;
      else if (kind === "skipif") token = `{{SKIPIF:${fld}|${op}|${cmp}}}`;
      else if (kind === "ask") token = `{{ASK:${bookmark}|${prompt}|${askDefault}}}`;
      else if (kind === "fill") token = `{{FILLIN:${prompt}|${askDefault}}}`;
      else if (kind === "mergerec") token = format ? `{{MERGERC:${format}}}` : "{{MERGERC}}";
      else if (kind === "mergeseq") token = format ? `{{MERGESEQ:${format}}}` : "{{MERGESEQ}}";
      else if (kind === "setbookmark") token = `{{SETBOOKMARK:${bookmark}|${bookmarkText}}}`;
      insertTextBlock(env, [token]);
      saveForm();
      kit.closeDialog("doc-mail-rules-dialog");
      feedback(document, "병합 규칙 삽입 완료");
    });

    return (e) => {
      env = e;
      loadForm();
      kit.note("doc-rule-status", "");
      kit.openDialog("doc-mail-rules-dialog");
    };
  }

  let openEnvLbl = null;
  let openAddr = null;
  let openGreet = null;
  let openRules = null;

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("doc-envelopes", (env) => {
    openEnvLbl ??= installEnvelopeLabelDialog(env);
    openEnvLbl(env, "envelope");
  });
  commands?.register("doc-labels", (env) => {
    openEnvLbl ??= installEnvelopeLabelDialog(env);
    openEnvLbl(env, "label");
  });
  commands?.register("doc-address-block", (env) => {
    openAddr ??= installAddressBlockDialog(env);
    openAddr(env);
  });
  commands?.register("doc-greeting-line", (env) => {
    openGreet ??= installGreetingDialog(env);
    openGreet(env);
  });
  commands?.register("doc-mail-rules", (env) => {
    openRules ??= installRulesDialog(env);
    openRules(env);
  });

  host.__CONSORSOFFICE_DOC_MAILINGS__ = {
    STORAGE_KEY,
    ENVELOPE_SIZES,
    LABEL_PRESETS,
    CUSTOM_LABEL_DEFAULTS,
    CUSTOM_LABEL_LIMITS,
    readSettings,
    writeSettings,
    resolveLabelSpec,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
