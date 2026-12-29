(function (host) {
  "use strict";

  // Document Mailings tools (`편지 ▸ 만들기 ▸ 봉투·레이블`, `필드 작성 및 삽입 ▸ 주소 블록·인사말·규칙·필드 일치`).
  // Integrates with `doc-mailmerge-data.js` (`evalMailRules`, `shouldSkipRecord`) and `#doc-mailmerge-dialog`.

  const STORAGE_KEY = "consorsoffice.doc.mailings.settings.v1";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const ENVELOPE_SIZES = Object.freeze([
    { id: "dl", name: "DL (110×220mm)", widthMm: 220, heightMm: 110 },
    { id: "c5", name: "C5 (162×229mm)", widthMm: 229, heightMm: 162 },
    { id: "b5", name: "B5 (176×250mm)", widthMm: 250, heightMm: 176 },
    { id: "com10", name: "표준 봉투 #10 (105×241mm)", widthMm: 241, heightMm: 105 },
    { id: "kr3", name: "장3호 (120×235mm)", widthMm: 235, heightMm: 120 },
  ]);

  const LABEL_VENDORS = Object.freeze([
    { id: "formtec", name: "폼텍" },
    { id: "avery", name: "Avery A4/A5" },
    { id: "custom", name: "기타/사용자 지정" },
  ]);

  const LABEL_PRESETS = Object.freeze([
    {
      id: "2x5",
      vendor: "formtec",
      code: "LS-3100",
      name: "폼텍 10칸 (2×5)",
      type: "주소 레이블",
      rows: 5,
      cols: 2,
      widthMm: 99.1,
      heightMm: 50.8,
      marginMm: 21.5,
      sideMarginMm: 4.7,
      vPitchMm: 50.8,
      hPitchMm: 101.6,
      pageSize: "a4",
      pageWidthMm: 210,
      pageHeightMm: 297,
    },
    {
      id: "2x7",
      vendor: "formtec",
      code: "LS-3104",
      name: "폼텍 14칸 (2×7)",
      type: "주소 레이블",
      rows: 7,
      cols: 2,
      widthMm: 99.1,
      heightMm: 38.1,
      marginMm: 15.1,
      sideMarginMm: 4.7,
      vPitchMm: 38.1,
      hPitchMm: 101.6,
      pageSize: "a4",
      pageWidthMm: 210,
      pageHeightMm: 297,
    },
    {
      id: "3x8",
      vendor: "formtec",
      code: "LS-3106",
      name: "폼텍 24칸 (3×8)",
      type: "주소 레이블",
      rows: 8,
      cols: 3,
      widthMm: 63.5,
      heightMm: 33.9,
      marginMm: 12.9,
      sideMarginMm: 7.2,
      vPitchMm: 33.9,
      hPitchMm: 66.0,
      pageSize: "a4",
      pageWidthMm: 210,
      pageHeightMm: 297,
    },
    {
      id: "3x7",
      vendor: "avery",
      code: "L7160",
      name: "Avery 21칸 (3×7)",
      type: "주소 레이블",
      rows: 7,
      cols: 3,
      widthMm: 63.5,
      heightMm: 38.1,
      marginMm: 15.1,
      sideMarginMm: 7.2,
      vPitchMm: 38.1,
      hPitchMm: 66.0,
      pageSize: "a4",
      pageWidthMm: 210,
      pageHeightMm: 297,
    },
    {
      id: "avery5160",
      vendor: "avery",
      code: "5160",
      name: "Avery 5160 (3×10)",
      type: "주소 레이블",
      rows: 10,
      cols: 3,
      widthMm: 66.7,
      heightMm: 25.4,
      marginMm: 12.7,
      sideMarginMm: 4.8,
      vPitchMm: 25.4,
      hPitchMm: 69.9,
      pageSize: "letter",
      pageWidthMm: 216,
      pageHeightMm: 279,
    },
  ]);

  const CUSTOM_LABEL_DEFAULTS = Object.freeze({
    name: "사용자 지정 레이블",
    rows: 5,
    cols: 2,
    widthMm: 90,
    heightMm: 40,
    marginMm: 10,
    sideMarginMm: 10,
    vPitchMm: 42,
    hPitchMm: 95,
    pageSize: "a4",
    pageWidthMm: 210,
    pageHeightMm: 297,
  });

  const CUSTOM_LABEL_LIMITS = Object.freeze({
    rows: [1, 20],
    cols: [1, 10],
    widthMm: [10, 210],
    heightMm: [10, 297],
    marginMm: [0, 50],
    sideMarginMm: [0, 50],
    vPitchMm: [10, 297],
    hPitchMm: [10, 210],
    pageWidthMm: [50, 420],
    pageHeightMm: [50, 594],
  });

  const ADDRESS_NAME_FORMATS = Object.freeze([
    { id: "full", label: "김철수" },
    { id: "title_full", label: "과장 김철수" },
    { id: "full_title", label: "김철수 과장" },
    { id: "last_title", label: "김 과장" },
    { id: "mr_full", label: "김철수 님" },
    { id: "full_formal", label: "김철수 귀하" },
  ]);

  const MATCH_FIELD_DEFS = Object.freeze([
    { key: "last", id: "doc-match-last", fallback: "성" },
    { key: "first", id: "doc-match-first", fallback: "성명" },
    { key: "title", id: "doc-match-title-fld", fallback: "호칭" },
    { key: "org", id: "doc-match-org", fallback: "기관명" },
    { key: "addr1", id: "doc-match-addr1", fallback: "주소" },
    { key: "city", id: "doc-match-city", fallback: "구/군/시" },
    { key: "state", id: "doc-match-state", fallback: "시/도" },
    { key: "zip", id: "doc-match-zip", fallback: "우편번호" },
    { key: "addr2", id: "doc-match-addr2", fallback: "" },
    { key: "country", id: "doc-match-country", fallback: "국가" },
  ]);

  const SAMPLE_RECORD = Object.freeze({
    성명: "김철수",
    성: "김",
    이름: "철수",
    호칭: "과장",
    기관명: "컨소르스",
    주소: "서울특별시 종로구 세종대로 1",
    우편번호: "03154",
    국가: "대한민국",
  });

  const ENVELOPE_SIZE_IDS = new Set(ENVELOPE_SIZES.map((s) => s.id));
  const LABEL_VENDOR_IDS = new Set(LABEL_VENDORS.map((v) => v.id));
  const LABEL_PRESET_IDS = new Set(LABEL_PRESETS.map((p) => p.id));
  const PAGE_SIZE_IDS = new Set(["a4", "letter", "custom"]);
  const FEED_FROM_IDS = new Set(["auto", "manual", "tray1", "tray2"]);
  const PRINTER_TYPE_IDS = new Set(["page", "continuous"]);
  const TRAY_IDS = new Set(["auto", "manual"]);
  const ADDR_NAME_FMT_IDS = new Set(ADDRESS_NAME_FORMATS.map((f) => f.id));
  const COUNTRY_MODES = new Set(["none", "always", "diff"]);
  const RULE_KINDS = new Set(["ask", "fill", "if", "mergerec", "mergeseq", "next", "nextif", "setbookmark", "skipif"]);
  const RULE_OPS = new Set(["==", "!=", "<", ">", "<=", ">=", "empty", "notEmpty", "contains"]);
  const GREETING_PREFIXES = new Set(["친애하는", "존경하는", "안녕하세요,", ""]);
  const GREETING_NAME_FORMATS = new Set(["full", "title_full", "last_title"]);
  const GREETING_SUFFIXES = new Set(["님께,", " 귀하", ",", ":"]);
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

  function hydrate(document, dialogId) {
    host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(dialogId, document);
  }

  function sanitizeCustomLabel(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const heightMm = numberIn(src.heightMm, CUSTOM_LABEL_LIMITS.heightMm, CUSTOM_LABEL_DEFAULTS.heightMm);
    const widthMm = numberIn(src.widthMm, CUSTOM_LABEL_LIMITS.widthMm, CUSTOM_LABEL_DEFAULTS.widthMm);
    const pageSize = PAGE_SIZE_IDS.has(src.pageSize) ? src.pageSize : CUSTOM_LABEL_DEFAULTS.pageSize;
    const defW = pageSize === "letter" ? 216 : 210;
    const defH = pageSize === "letter" ? 279 : 297;
    return {
      name: clampText(src.name, 64).trim() || CUSTOM_LABEL_DEFAULTS.name,
      rows: intIn(src.rows, CUSTOM_LABEL_LIMITS.rows, CUSTOM_LABEL_DEFAULTS.rows),
      cols: intIn(src.cols, CUSTOM_LABEL_LIMITS.cols, CUSTOM_LABEL_DEFAULTS.cols),
      widthMm,
      heightMm,
      marginMm: numberIn(src.marginMm, CUSTOM_LABEL_LIMITS.marginMm, CUSTOM_LABEL_DEFAULTS.marginMm),
      sideMarginMm: numberIn(src.sideMarginMm, CUSTOM_LABEL_LIMITS.sideMarginMm, CUSTOM_LABEL_DEFAULTS.sideMarginMm),
      vPitchMm: numberIn(src.vPitchMm, CUSTOM_LABEL_LIMITS.vPitchMm, Math.max(heightMm, CUSTOM_LABEL_DEFAULTS.vPitchMm)),
      hPitchMm: numberIn(src.hPitchMm, CUSTOM_LABEL_LIMITS.hPitchMm, Math.max(widthMm, CUSTOM_LABEL_DEFAULTS.hPitchMm)),
      pageSize,
      pageWidthMm: numberIn(src.pageWidthMm, CUSTOM_LABEL_LIMITS.pageWidthMm, defW),
      pageHeightMm: numberIn(src.pageHeightMm, CUSTOM_LABEL_LIMITS.pageHeightMm, defH),
    };
  }

  function sanitizeCustomList(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList.slice(0, 24)) {
      if (!item || typeof item !== "object") continue;
      const id = clampText(item.id, 48).trim();
      if (!id || !id.startsWith("custom-") || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, ...sanitizeCustomLabel(item) });
    }
    return out;
  }

  function defaultMatchFields() {
    const out = {};
    for (const def of MATCH_FIELD_DEFS) out[def.key] = def.fallback;
    return out;
  }

  function defaultSettings() {
    return {
      envelope: {
        to: "",
        from: "",
        size: "dl",
        omitFrom: false,
        toLeftMm: 0,
        toTopMm: 0,
        fromLeftMm: 0,
        fromTopMm: 0,
        feedMethod: 0,
        feedFace: "up",
        feedRotate: false,
        feedFrom: "auto",
      },
      label: {
        text: "",
        useReturn: false,
        mode: "full",
        singleRow: 1,
        singleCol: 1,
        printerType: "page",
        tray: "auto",
        vendor: "formtec",
        preset: "2x5",
        custom: { ...CUSTOM_LABEL_DEFAULTS },
        customList: [],
      },
      addressBlock: {
        includeName: true,
        nameFormat: "full",
        includeOrg: true,
        includeAddr: true,
        countryMode: "diff",
        country: "대한민국",
        destFormat: true,
        mapName: "성명",
        mapOrg: "기관명",
        mapAddr: "주소",
        mapZip: "우편번호",
        matchFields: defaultMatchFields(),
        rememberMatch: true,
      },
      greeting: {
        prefix: "친애하는",
        nameFormat: "full",
        field: "성명",
        suffix: "님께,",
        fallback: "고객님께,",
      },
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
        askOnce: false,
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
    const customList = sanitizeCustomList(label.customList);
    const customIds = new Set(customList.map((c) => c.id));
    const rawPreset = String(label.preset || "");
    const preset = LABEL_PRESET_IDS.has(rawPreset) || rawPreset === "custom" || customIds.has(rawPreset)
      ? rawPreset
      : defaults.label.preset;
    const rawMatch = addr.matchFields && typeof addr.matchFields === "object" ? addr.matchFields : {};
    const matchFields = defaultMatchFields();
    for (const def of MATCH_FIELD_DEFS) {
      if (Object.hasOwn(rawMatch, def.key)) matchFields[def.key] = clampText(rawMatch[def.key], 64);
    }
    const mapName = clampText(addr.mapName, 64) || matchFields.first || defaults.addressBlock.mapName;
    const mapOrg = clampText(addr.mapOrg, 64) || matchFields.org || defaults.addressBlock.mapOrg;
    const mapAddr = clampText(addr.mapAddr, 64) || matchFields.addr1 || defaults.addressBlock.mapAddr;
    const mapZip = clampText(addr.mapZip, 64) || matchFields.zip || defaults.addressBlock.mapZip;
    return {
      envelope: {
        to: clampText(env.to, 512),
        from: clampText(env.from, 512),
        size: ENVELOPE_SIZE_IDS.has(env.size) ? env.size : defaults.envelope.size,
        omitFrom: env.omitFrom === true,
        toLeftMm: numberIn(env.toLeftMm, [0, 200], 0),
        toTopMm: numberIn(env.toTopMm, [0, 200], 0),
        fromLeftMm: numberIn(env.fromLeftMm, [0, 200], 0),
        fromTopMm: numberIn(env.fromTopMm, [0, 200], 0),
        feedMethod: intIn(env.feedMethod, [0, 5], 0),
        feedFace: env.feedFace === "down" ? "down" : "up",
        feedRotate: env.feedRotate === true,
        feedFrom: FEED_FROM_IDS.has(env.feedFrom) ? env.feedFrom : "auto",
      },
      label: {
        text: clampText(label.text, 512),
        useReturn: label.useReturn === true,
        mode: label.mode === "single" ? "single" : "full",
        singleRow: intIn(label.singleRow, [1, 20], 1),
        singleCol: intIn(label.singleCol, [1, 10], 1),
        printerType: PRINTER_TYPE_IDS.has(label.printerType) ? label.printerType : "page",
        tray: TRAY_IDS.has(label.tray) ? label.tray : "auto",
        vendor: LABEL_VENDOR_IDS.has(label.vendor) ? label.vendor : defaults.label.vendor,
        preset,
        custom: sanitizeCustomLabel(label.custom),
        customList,
      },
      addressBlock: {
        includeName: addr.includeName !== false,
        nameFormat: ADDR_NAME_FMT_IDS.has(addr.nameFormat) ? addr.nameFormat : "full",
        includeOrg: addr.includeOrg !== false,
        includeAddr: addr.includeAddr !== false,
        countryMode: COUNTRY_MODES.has(addr.countryMode) ? addr.countryMode : "diff",
        country: clampText(addr.country, 64) || "대한민국",
        destFormat: addr.destFormat !== false,
        mapName,
        mapOrg,
        mapAddr,
        mapZip,
        matchFields,
        rememberMatch: addr.rememberMatch !== false,
      },
      greeting: {
        prefix: GREETING_PREFIXES.has(greet.prefix) ? greet.prefix : defaults.greeting.prefix,
        nameFormat: GREETING_NAME_FORMATS.has(greet.nameFormat) ? greet.nameFormat : "full",
        field: clampText(greet.field, 64) || defaults.greeting.field,
        suffix: GREETING_SUFFIXES.has(greet.suffix) ? greet.suffix : defaults.greeting.suffix,
        fallback: clampText(greet.fallback, 64) || defaults.greeting.fallback,
      },
      rule: {
        kind: RULE_KINDS.has(rule.kind) ? rule.kind : defaults.rule.kind,
        field: clampText(rule.field, 64) || defaults.rule.field,
        op: RULE_OPS.has(rule.op) ? rule.op : defaults.rule.op,
        compare: clampText(rule.compare, 128),
        trueText: clampText(rule.trueText, 256),
        falseText: clampText(rule.falseText, 256),
        bookmark: clampText(rule.bookmark, 64) || defaults.rule.bookmark,
        prompt: clampText(rule.prompt, 256) || defaults.rule.prompt,
        askDefault: clampText(rule.askDefault, 256),
        askOnce: rule.askOnce === true,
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

  function vendorName(vendorId) {
    return LABEL_VENDORS.find((v) => v.id === vendorId)?.name || LABEL_VENDORS[0].name;
  }

  function resolveLabelSpec(presetId, custom, customList) {
    if (presetId === "custom") {
      const c = sanitizeCustomLabel(custom);
      return {
        id: "custom",
        vendor: "custom",
        code: c.name,
        name: c.name + " (" + c.cols + "×" + c.rows + ")",
        type: "사용자 지정",
        rows: c.rows,
        cols: c.cols,
        widthMm: c.widthMm,
        heightMm: c.heightMm,
        marginMm: c.marginMm,
        sideMarginMm: c.sideMarginMm,
        vPitchMm: c.vPitchMm,
        hPitchMm: c.hPitchMm,
        pageSize: c.pageSize,
        pageWidthMm: c.pageWidthMm,
        pageHeightMm: c.pageHeightMm,
        custom: true,
      };
    }
    const list = Array.isArray(customList) ? customList : readSettings().label.customList;
    const foundCustom = list.find((c) => c.id === presetId);
    if (foundCustom) {
      return {
        id: foundCustom.id,
        vendor: "custom",
        code: foundCustom.name,
        name: foundCustom.name + " (" + foundCustom.cols + "×" + foundCustom.rows + ")",
        type: "사용자 지정",
        rows: foundCustom.rows,
        cols: foundCustom.cols,
        widthMm: foundCustom.widthMm,
        heightMm: foundCustom.heightMm,
        marginMm: foundCustom.marginMm,
        sideMarginMm: foundCustom.sideMarginMm,
        vPitchMm: foundCustom.vPitchMm,
        hPitchMm: foundCustom.hPitchMm,
        pageSize: foundCustom.pageSize,
        pageWidthMm: foundCustom.pageWidthMm,
        pageHeightMm: foundCustom.pageHeightMm,
        custom: true,
      };
    }
    return LABEL_PRESETS.find((p) => p.id === presetId) || LABEL_PRESETS[0];
  }

  // ---- Safe SVG Builders (no innerHTML, no literal px inline styles)

  function svgEl(document, tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    return el;
  }

  function buildEnvelopePreviewSvg(document, cfg) {
    const svg = svgEl(document, "svg", {
      viewBox: "0 0 112 64",
      width: "100%",
      height: "100%",
      "aria-hidden": "true",
    });
    svg.appendChild(svgEl(document, "rect", {
      x: 4, y: 4, width: 104, height: 56, rx: 2,
      fill: "var(--doc-paper)", stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.45, "stroke-width": 1.2,
    }));
    svg.appendChild(svgEl(document, "rect", {
      x: 92, y: 9, width: 10, height: 12, rx: 1,
      fill: "none", stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.55, "stroke-width": 1, "stroke-dasharray": "2 1",
    }));
    const fx = 10 + Math.min(22, Math.round((Number(cfg?.fromLeftMm) || 0) * 0.25));
    const fy = 12 + Math.min(12, Math.round((Number(cfg?.fromTopMm) || 0) * 0.25));
    if (!cfg?.omitFrom) {
      svg.appendChild(svgEl(document, "line", { x1: fx, y1: fy, x2: fx + 24, y2: fy, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.65, "stroke-width": 1.5 }));
      svg.appendChild(svgEl(document, "line", { x1: fx, y1: fy + 4, x2: fx + 18, y2: fy + 4, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.55, "stroke-width": 1.2 }));
    }
    const tx = 40 + Math.min(24, Math.round((Number(cfg?.toLeftMm) || 0) * 0.25));
    const ty = 32 + Math.min(14, Math.round((Number(cfg?.toTopMm) || 0) * 0.25));
    svg.appendChild(svgEl(document, "line", { x1: tx, y1: ty, x2: Math.min(98, tx + 34), y2: ty, stroke: "var(--modal-dc-icon-ink)", "stroke-width": 1.8 }));
    svg.appendChild(svgEl(document, "line", { x1: tx, y1: ty + 5, x2: Math.min(98, tx + 40), y2: ty + 5, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.85, "stroke-width": 1.4 }));
    svg.appendChild(svgEl(document, "line", { x1: tx, y1: ty + 10, x2: Math.min(98, tx + 28), y2: ty + 10, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.85, "stroke-width": 1.4 }));
    return svg;
  }

  function buildFeedMethodSvg(document, cfg) {
    const method = Math.max(0, Math.min(5, Number(cfg?.method) || 0));
    const faceDown = cfg?.face === "down";
    const rotate = cfg?.rotate === true;
    const portrait = method >= 3;
    const align = method % 3;
    const svg = svgEl(document, "svg", {
      viewBox: "0 0 48 48",
      width: "100%",
      height: "100%",
      "aria-hidden": "true",
    });
    // Printer tray silhouette at bottom
    svg.appendChild(svgEl(document, "rect", {
      x: 4, y: 31, width: 40, height: 12, rx: 2,
      fill: "var(--ui-bg-light)", stroke: "var(--ui-border-strong)", "stroke-width": 1.1,
    }));
    svg.appendChild(svgEl(document, "line", {
      x1: 9, y1: 35, x2: 39, y2: 35, stroke: "var(--ui-border-strong)", "stroke-width": 1,
    }));
    // Envelope inside tray (paper surface uses fixed dark ink in both light & dark themes)
    const ew = portrait ? 13 : 20;
    const eh = portrait ? 22 : 14;
    const ex = align === 0 ? 8 : align === 1 ? Math.round((48 - ew) / 2) : 40 - ew;
    const ey = portrait ? 10 : 18;
    const g = svgEl(document, "g", rotate ? { transform: `rotate(180 ${ex + ew / 2} ${ey + eh / 2})` } : {});
    g.appendChild(svgEl(document, "rect", {
      x: ex, y: ey, width: ew, height: eh, rx: 1,
      fill: "var(--doc-paper)", stroke: "var(--modal-dc-icon-ink)", "stroke-width": 1.1,
    }));
    if (faceDown) {
      g.appendChild(svgEl(document, "path", {
        d: `M${ex} ${ey} L${ex + ew / 2} ${ey + Math.round(eh * 0.45)} L${ex + ew} ${ey}`,
        fill: "none", stroke: "var(--ui-link)", "stroke-width": 1.1,
      }));
    } else {
      g.appendChild(svgEl(document, "rect", {
        x: ex + ew - 4.5, y: ey + 2, width: 2.5, height: 3,
        fill: "var(--ui-link)",
      }));
      g.appendChild(svgEl(document, "line", {
        x1: ex + 2.5, y1: ey + Math.round(eh * 0.55), x2: ex + ew - 3, y2: ey + Math.round(eh * 0.55),
        stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.7, "stroke-width": 1,
      }));
      g.appendChild(svgEl(document, "line", {
        x1: ex + 2.5, y1: ey + Math.round(eh * 0.75), x2: ex + ew - 5, y2: ey + Math.round(eh * 0.75),
        stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.7, "stroke-width": 1,
      }));
    }
    svg.appendChild(g);
    // Feed direction arrow
    svg.appendChild(svgEl(document, "path", {
      d: "M24 3 L24 8 M21.5 6 L24 8.5 L26.5 6",
      fill: "none", stroke: "var(--accent-strong)", "stroke-width": 1.2, "stroke-linecap": "round",
    }));
    return svg;
  }

  function buildLabelCardPreviewSvg(document, spec) {
    const svg = svgEl(document, "svg", {
      viewBox: "0 0 156 58",
      width: "100%",
      height: "100%",
      "aria-hidden": "true",
    });
    svg.appendChild(svgEl(document, "rect", {
      x: 16, y: 7, width: 124, height: 44, rx: 3,
      fill: "var(--doc-paper)", stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.45, "stroke-width": 1.2,
    }));
    const cols = Math.min(4, Math.max(1, spec.cols || 2));
    const rows = Math.min(4, Math.max(1, spec.rows || 5));
    const cw = 36 / cols;
    const ch = 26 / rows;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        svg.appendChild(svgEl(document, "rect", {
          x: 24 + c * cw, y: 16 + r * ch, width: Math.max(3, cw - 2), height: Math.max(3, ch - 2), rx: 0.8,
          fill: "var(--ui-link)", "fill-opacity": 0.14, stroke: "var(--ui-link)", "stroke-width": 0.7,
        }));
      }
    }
    svg.appendChild(svgEl(document, "line", { x1: 72, y1: 21, x2: 128, y2: 21, stroke: "var(--modal-dc-icon-ink)", "stroke-width": 1.6 }));
    svg.appendChild(svgEl(document, "line", { x1: 72, y1: 29, x2: 120, y2: 29, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.65, "stroke-width": 1.3 }));
    svg.appendChild(svgEl(document, "line", { x1: 72, y1: 37, x2: 112, y2: 37, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.65, "stroke-width": 1.3 }));
    return svg;
  }

  function buildLabelDetailDiagramSvg(document, spec) {
    const svg = svgEl(document, "svg", {
      viewBox: "0 0 360 92",
      width: "100%",
      height: "100%",
      "aria-hidden": "true",
    });
    // Sheet frame (paper surface uses fixed dark ink in both light & dark themes)
    svg.appendChild(svgEl(document, "rect", {
      x: 20, y: 6, width: 320, height: 82, rx: 2,
      fill: "var(--doc-paper)", stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.45, "stroke-width": 1.1,
    }));
    // 2x2 sample labels
    const cells = [
      [42, 16, 118, 22],
      [182, 16, 118, 22],
      [42, 46, 118, 22],
      [182, 46, 118, 22],
    ];
    for (const [x, y, w, h] of cells) {
      svg.appendChild(svgEl(document, "rect", {
        x, y, width: w, height: h, rx: 2,
        fill: "var(--ui-link)", "fill-opacity": 0.12, stroke: "var(--ui-link)", "stroke-width": 1,
      }));
    }
    // Measurement guide lines
    svg.appendChild(svgEl(document, "line", { x1: 100, y1: 6, x2: 100, y2: 16, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.6, "stroke-width": 1, "stroke-dasharray": "2 1" }));
    svg.appendChild(svgEl(document, "line", { x1: 20, y1: 27, x2: 42, y2: 27, stroke: "var(--modal-dc-icon-ink)", "stroke-opacity": 0.6, "stroke-width": 1, "stroke-dasharray": "2 1" }));
    svg.appendChild(svgEl(document, "line", { x1: 160, y1: 27, x2: 182, y2: 27, stroke: "var(--ui-link)", "stroke-width": 1 }));
    svg.appendChild(svgEl(document, "line", { x1: 100, y1: 38, x2: 100, y2: 46, stroke: "var(--ui-link)", "stroke-width": 1 }));
    const lbl = svgEl(document, "text", {
      x: 180, y: 82, "text-anchor": "middle", "font-size": 9, fill: "var(--modal-dc-icon-ink)", "fill-opacity": 0.72,
    });
    lbl.textContent = `${spec.cols}×${spec.rows} · ${spec.widthMm}×${spec.heightMm}mm · ${spec.pageWidthMm}×${spec.pageHeightMm}mm`;
    svg.appendChild(lbl);
    return svg;
  }

  // ---- Document Insertion Helpers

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
    if (Number(data?.feedMethod) > 0) box.dataset.eoEnvelopeFeed = String(data.feedMethod);
    if (data?.feedFace === "down") box.dataset.eoEnvelopeFace = "down";
    if (data?.feedRotate) box.dataset.eoEnvelopeRotate = "1";
    const fromText = String(data?.fromText ?? "").trim();
    const toText = String(data?.toText ?? "").trim();
    if (!data?.omitFrom && fromText) {
      const fromP = document.createElement("p");
      fromP.className = "eo-envelope-from";
      if (Number(data?.fromLeftMm) > 0) fromP.dataset.eoOffsetLeftMm = String(data.fromLeftMm);
      if (Number(data?.fromTopMm) > 0) fromP.dataset.eoOffsetTopMm = String(data.fromTopMm);
      fromP.textContent = fromText;
      box.appendChild(fromP);
    }
    const toP = document.createElement("p");
    toP.className = "eo-envelope-to";
    if (Number(data?.toLeftMm) > 0) toP.dataset.eoOffsetLeftMm = String(data.toLeftMm);
    if (Number(data?.toTopMm) > 0) toP.dataset.eoOffsetTopMm = String(data.toTopMm);
    toP.textContent = toText || "{{성명}}";
    box.appendChild(toP);
    return { box, preset };
  }

  function insertEnvelope(env, toText, fromText, sizeId, options = {}) {
    const editor = env.editor;
    const document = env.document;
    if (!editor) return false;
    const { box, preset } = buildEnvelopeElement(document, {
      toText,
      fromText,
      sizeId,
      omitFrom: options.omitFrom,
      toLeftMm: options.toLeftMm,
      toTopMm: options.toTopMm,
      fromLeftMm: options.fromLeftMm,
      fromTopMm: options.fromTopMm,
      feedMethod: options.feedMethod,
      feedFace: options.feedFace,
      feedRotate: options.feedRotate,
    });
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

  function buildLabelSheetElement(document, text, spec, modeOpts = {}) {
    const body = String(text ?? "").trim() || "{{성명}}";
    const single = modeOpts.mode === "single";
    const targetRow = Math.max(1, Math.min(spec.rows, Number(modeOpts.singleRow) || 1)) - 1;
    const targetCol = Math.max(1, Math.min(spec.cols, Number(modeOpts.singleCol) || 1)) - 1;
    const table = document.createElement("table");
    table.className = "eo-label-sheet";
    table.dataset.eoLabelPreset = spec.custom ? "custom" : spec.id;
    if (single) {
      table.dataset.eoLabelMode = "single";
      table.dataset.eoLabelRow = String(targetRow + 1);
      table.dataset.eoLabelCol = String(targetCol + 1);
    }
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
        p.textContent = (!single || (r === targetRow && c === targetCol)) ? body : "";
        td.appendChild(p);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function insertLabels(env, text, presetId, custom, modeOpts = {}) {
    const editor = env.editor;
    const document = env.document;
    if (!editor) return false;
    const spec = resolveLabelSpec(presetId, custom);
    const table = buildLabelSheetElement(document, text, spec, modeOpts);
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

  // ---- 봉투 옵션 (`#doc-envelope-options-dialog`)

  function installEnvelopeOptionsDialog(env0) {
    const document = env0.document;
    hydrate(document, "doc-envelope-options-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let onSaved = null;
    let activeTab = "envelope";
    let selectedFeed = 0;

    kit.fillOptions("doc-env-opt-size", ENVELOPE_SIZES.map((item) => [item.id, item.name]));

    const buildFeedTiles = () => {
      const group = document.getElementById("doc-env-feed-group");
      if (!group) return;
      const face = document.getElementById("doc-env-face-down")?.checked ? "down" : "up";
      const rotate = kit.checked("doc-env-feed-rotate");
      group.replaceChildren();
      for (let i = 0; i < 6; i += 1) {
        const label = document.createElement("label");
        label.className = "icon-radio-card" + (i === selectedFeed ? " selected" : "");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "doc-env-feed-method";
        radio.className = "icon-radio-input";
        radio.value = String(i);
        radio.checked = i === selectedFeed;
        radio.setAttribute("aria-label", "공급 방법 " + (i + 1));
        radio.addEventListener("change", () => {
          selectedFeed = i;
          for (const card of group.querySelectorAll(".icon-radio-card")) {
            card.classList.toggle("selected", card.querySelector("input")?.value === String(selectedFeed));
          }
        });
        const iconBox = document.createElement("span");
        iconBox.className = "icon-radio-icon";
        iconBox.appendChild(buildFeedMethodSvg(document, { method: i, face, rotate }));
        label.appendChild(radio);
        label.appendChild(iconBox);
        group.appendChild(label);
      }
    };

    const syncPreview = () => {
      const hostEl = document.getElementById("doc-env-opt-preview");
      if (!hostEl) return;
      const settings = readSettings().envelope;
      hostEl.replaceChildren(buildEnvelopePreviewSvg(document, {
        omitFrom: settings.omitFrom,
        sizeId: kit.val("doc-env-opt-size") || settings.size,
        toLeftMm: Number(kit.val("doc-env-to-left")) || 0,
        toTopMm: Number(kit.val("doc-env-to-top")) || 0,
        fromLeftMm: Number(kit.val("doc-env-from-left")) || 0,
        fromTopMm: Number(kit.val("doc-env-from-top")) || 0,
      }));
    };

    const switchTab = (tab) => {
      activeTab = tab === "printing" ? "printing" : "envelope";
      for (const btn of document.querySelectorAll("#doc-envelope-options-dialog [data-env-opt-tab]")) {
        const on = btn.dataset.envOptTab === activeTab;
        btn.classList.toggle("active", on);
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
      const envPane = document.getElementById("doc-env-opt-pane");
      const prtPane = document.getElementById("doc-env-print-pane");
      const resetBtn = document.getElementById("btn-doc-env-opt-reset");
      if (envPane) envPane.hidden = activeTab !== "envelope";
      if (prtPane) prtPane.hidden = activeTab !== "printing";
      if (resetBtn) resetBtn.hidden = activeTab !== "printing";
    };

    for (const btn of document.querySelectorAll("#doc-envelope-options-dialog [data-env-opt-tab]")) {
      btn.addEventListener("click", () => switchTab(btn.dataset.envOptTab));
    }
    for (const id of ["doc-env-opt-size", "doc-env-to-left", "doc-env-to-top", "doc-env-from-left", "doc-env-from-top"]) {
      document.getElementById(id)?.addEventListener("input", syncPreview);
      document.getElementById(id)?.addEventListener("change", syncPreview);
    }
    for (const id of ["doc-env-face-up", "doc-env-face-down", "doc-env-feed-rotate"]) {
      document.getElementById(id)?.addEventListener("change", buildFeedTiles);
    }

    const openFontPicker = () => {
      const cmdBtn = document.querySelector('[data-studio-menu-cmd="format-font"]');
      if (cmdBtn) cmdBtn.click();
      else feedback(document, "글꼴 설정은 문서 본문 서식을 따릅니다");
    };
    document.getElementById("btn-doc-env-to-font")?.addEventListener("click", openFontPicker);
    document.getElementById("btn-doc-env-from-font")?.addEventListener("click", openFontPicker);

    document.getElementById("btn-doc-env-opt-reset")?.addEventListener("click", () => {
      selectedFeed = 0;
      const up = document.getElementById("doc-env-face-up");
      if (up) up.checked = true;
      kit.setChecked("doc-env-feed-rotate", false);
      kit.setSelect("doc-env-feed-from", "auto");
      buildFeedTiles();
    });

    document.getElementById("btn-doc-env-opt-ok")?.addEventListener("click", () => {
      const current = readSettings().envelope;
      writeSettings({
        envelope: {
          ...current,
          size: kit.val("doc-env-opt-size") || current.size,
          toLeftMm: numberIn(kit.val("doc-env-to-left"), [0, 200], 0),
          toTopMm: numberIn(kit.val("doc-env-to-top"), [0, 200], 0),
          fromLeftMm: numberIn(kit.val("doc-env-from-left"), [0, 200], 0),
          fromTopMm: numberIn(kit.val("doc-env-from-top"), [0, 200], 0),
          feedMethod: selectedFeed,
          feedFace: document.getElementById("doc-env-face-down")?.checked ? "down" : "up",
          feedRotate: kit.checked("doc-env-feed-rotate"),
          feedFrom: kit.val("doc-env-feed-from") || "auto",
        },
      });
      kit.closeDialog("doc-envelope-options-dialog");
      onSaved?.();
    });

    return (initialTab, callback) => {
      onSaved = callback || null;
      const settings = readSettings().envelope;
      kit.setSelect("doc-env-opt-size", settings.size);
      kit.setVal("doc-env-to-left", String(settings.toLeftMm));
      kit.setVal("doc-env-to-top", String(settings.toTopMm));
      kit.setVal("doc-env-from-left", String(settings.fromLeftMm));
      kit.setVal("doc-env-from-top", String(settings.fromTopMm));
      selectedFeed = settings.feedMethod;
      const up = document.getElementById("doc-env-face-up");
      const down = document.getElementById("doc-env-face-down");
      if (up) up.checked = settings.feedFace !== "down";
      if (down) down.checked = settings.feedFace === "down";
      kit.setChecked("doc-env-feed-rotate", settings.feedRotate);
      kit.setSelect("doc-env-feed-from", settings.feedFrom);
      buildFeedTiles();
      syncPreview();
      switchTab(initialTab || "envelope");
      kit.openDialog("doc-envelope-options-dialog");
    };
  }

  // ---- 레이블 세부 정보 (`#doc-label-details-dialog`)

  function installLabelDetailsDialog(env0) {
    const document = env0.document;
    hydrate(document, "doc-label-details-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let onSaved = null;
    let editingId = null;

    const readSpecDraft = () => ({
      name: kit.val("doc-lbl-detail-name").trim() || CUSTOM_LABEL_DEFAULTS.name,
      marginMm: Number(kit.val("doc-lbl-custom-margin")) || 0,
      sideMarginMm: Number(kit.val("doc-lbl-custom-side")) || 0,
      vPitchMm: Number(kit.val("doc-lbl-custom-vpitch")) || 40,
      hPitchMm: Number(kit.val("doc-lbl-custom-hpitch")) || 90,
      heightMm: Number(kit.val("doc-lbl-custom-height")) || 40,
      widthMm: Number(kit.val("doc-lbl-custom-width")) || 90,
      cols: Number(kit.val("doc-lbl-custom-cols")) || 2,
      rows: Number(kit.val("doc-lbl-custom-rows")) || 5,
      pageSize: kit.val("doc-lbl-detail-page") || "a4",
      pageWidthMm: Number(kit.val("doc-lbl-detail-page-w")) || 210,
      pageHeightMm: Number(kit.val("doc-lbl-detail-page-h")) || 297,
    });

    const syncDiagram = () => {
      const el = document.getElementById("doc-lbl-detail-diagram");
      if (el) el.replaceChildren(buildLabelDetailDiagramSvg(document, readSpecDraft()));
    };

    const syncPageInputs = () => {
      const ps = kit.val("doc-lbl-detail-page") || "a4";
      const wEl = document.getElementById("doc-lbl-detail-page-w");
      const hEl = document.getElementById("doc-lbl-detail-page-h");
      if (ps === "a4") {
        kit.setVal("doc-lbl-detail-page-w", "210");
        kit.setVal("doc-lbl-detail-page-h", "297");
      } else if (ps === "letter") {
        kit.setVal("doc-lbl-detail-page-w", "216");
        kit.setVal("doc-lbl-detail-page-h", "279");
      }
      const ro = ps !== "custom";
      if (wEl) wEl.disabled = ro;
      if (hEl) hEl.disabled = ro;
      syncDiagram();
    };

    document.getElementById("doc-lbl-detail-page")?.addEventListener("change", syncPageInputs);
    for (const id of [
      "doc-lbl-custom-margin", "doc-lbl-custom-side", "doc-lbl-custom-vpitch", "doc-lbl-custom-hpitch",
      "doc-lbl-custom-height", "doc-lbl-custom-width", "doc-lbl-custom-cols", "doc-lbl-custom-rows",
      "doc-lbl-detail-page-w", "doc-lbl-detail-page-h",
    ]) {
      document.getElementById(id)?.addEventListener("input", syncDiagram);
      document.getElementById(id)?.addEventListener("change", syncDiagram);
    }

    const validateForm = () => {
      const checks = [
        ["rows", "doc-lbl-custom-rows", "세로 레이블 수", true],
        ["cols", "doc-lbl-custom-cols", "가로 레이블 수", true],
        ["widthMm", "doc-lbl-custom-width", "레이블 너비", false],
        ["heightMm", "doc-lbl-custom-height", "레이블 높이", false],
        ["marginMm", "doc-lbl-custom-margin", "위쪽 여백", false],
        ["sideMarginMm", "doc-lbl-custom-side", "측면 여백", false],
        ["vPitchMm", "doc-lbl-custom-vpitch", "세로 피치", false],
        ["hPitchMm", "doc-lbl-custom-hpitch", "가로 피치", false],
        ["pageWidthMm", "doc-lbl-detail-page-w", "페이지 너비", false],
        ["pageHeightMm", "doc-lbl-detail-page-h", "페이지 높이", false],
      ];
      const out = {
        name: kit.val("doc-lbl-detail-name").trim() || CUSTOM_LABEL_DEFAULTS.name,
        pageSize: kit.val("doc-lbl-detail-page") || "a4",
      };
      for (const [key, id, label, isInt] of checks) {
        const [lo, hi] = CUSTOM_LABEL_LIMITS[key];
        const raw = String(kit.val(id) ?? "").trim();
        const numeric = isInt ? /^\d+$/.test(raw) : raw !== "";
        const n = Number(raw);
        if (!numeric || !Number.isFinite(n) || n < lo || n > hi) {
          return { ok: false, error: label + "은(는) " + lo + "~" + hi + " 범위여야 합니다." };
        }
        out[key] = isInt ? Math.trunc(n) : Math.round(n * 10) / 10;
      }
      return { ok: true, custom: out };
    };

    document.getElementById("btn-doc-lbl-detail-ok")?.addEventListener("click", () => {
      const parsed = validateForm();
      if (!parsed.ok) {
        kit.note("doc-lbl-detail-status", parsed.error);
        return;
      }
      const current = readSettings().label;
      let list = [...(current.customList || [])];
      let nextPresetId = "custom";
      if (editingId === "new") {
        nextPresetId = "custom-" + Date.now();
        list.push({ id: nextPresetId, ...parsed.custom });
      } else if (editingId && editingId.startsWith("custom-")) {
        nextPresetId = editingId;
        list = list.map((item) => (item.id === editingId ? { id: editingId, ...parsed.custom } : item));
      } else {
        nextPresetId = "custom";
      }
      writeSettings({
        label: {
          ...current,
          vendor: "custom",
          preset: nextPresetId,
          custom: parsed.custom,
          customList: list,
        },
      });
      kit.closeDialog("doc-label-details-dialog");
      onSaved?.(nextPresetId);
    });

    return (mode, spec, callback) => {
      onSaved = callback || null;
      editingId = mode === "new" ? "new" : (spec?.id || "custom");
      const titleEl = document.getElementById("doc-lbl-detail-title");
      if (titleEl) titleEl.textContent = mode === "new" ? "레이블 세부 정보" : (spec?.name || "레이블 세부 정보");
      const src = spec || readSettings().label.custom;
      kit.setVal("doc-lbl-detail-name", mode === "new" ? CUSTOM_LABEL_DEFAULTS.name : (src.code || src.name || CUSTOM_LABEL_DEFAULTS.name));
      kit.setVal("doc-lbl-custom-margin", String(src.marginMm ?? CUSTOM_LABEL_DEFAULTS.marginMm));
      kit.setVal("doc-lbl-custom-side", String(src.sideMarginMm ?? CUSTOM_LABEL_DEFAULTS.sideMarginMm));
      kit.setVal("doc-lbl-custom-vpitch", String(src.vPitchMm ?? src.heightMm ?? CUSTOM_LABEL_DEFAULTS.vPitchMm));
      kit.setVal("doc-lbl-custom-hpitch", String(src.hPitchMm ?? src.widthMm ?? CUSTOM_LABEL_DEFAULTS.hPitchMm));
      kit.setVal("doc-lbl-custom-height", String(src.heightMm ?? CUSTOM_LABEL_DEFAULTS.heightMm));
      kit.setVal("doc-lbl-custom-width", String(src.widthMm ?? CUSTOM_LABEL_DEFAULTS.widthMm));
      kit.setVal("doc-lbl-custom-cols", String(src.cols ?? CUSTOM_LABEL_DEFAULTS.cols));
      kit.setVal("doc-lbl-custom-rows", String(src.rows ?? CUSTOM_LABEL_DEFAULTS.rows));
      kit.setSelect("doc-lbl-detail-page", PAGE_SIZE_IDS.has(src.pageSize) ? src.pageSize : "a4");
      kit.setVal("doc-lbl-detail-page-w", String(src.pageWidthMm ?? 210));
      kit.setVal("doc-lbl-detail-page-h", String(src.pageHeightMm ?? 297));
      kit.note("doc-lbl-detail-status", "");
      syncPageInputs();
      kit.openDialog("doc-label-details-dialog");
    };
  }

  // ---- 레이블 옵션 (`#doc-label-options-dialog`)

  function installLabelOptionsDialog(env0, openDetails) {
    const document = env0.document;
    hydrate(document, "doc-label-options-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let onSaved = null;
    let selectedPreset = "2x5";

    kit.fillOptions("doc-lbl-opt-vendor", LABEL_VENDORS.map((v) => [v.id, v.name]));

    const itemsForVendor = (vendorId) => {
      const settings = readSettings().label;
      if (vendorId === "custom") {
        const list = (settings.customList || []).map((c) => resolveLabelSpec(c.id, settings.custom, settings.customList));
        list.unshift(resolveLabelSpec("custom", settings.custom, settings.customList));
        return list;
      }
      return LABEL_PRESETS.filter((p) => p.vendor === vendorId);
    };

    const syncSpecBox = (spec) => {
      const set = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
      };
      set("doc-lbl-spec-type", spec.type || "주소 레이블");
      set("doc-lbl-spec-height", spec.heightMm + " mm");
      set("doc-lbl-spec-width", spec.widthMm + " mm");
      set("doc-lbl-spec-page", (spec.pageSize === "letter" ? "Letter" : "A4") + " (" + spec.pageWidthMm + "×" + spec.pageHeightMm + "mm)");
      const delBtn = document.getElementById("btn-doc-lbl-opt-delete");
      if (delBtn) delBtn.disabled = !String(spec.id || "").startsWith("custom-");
    };

    const renderProductList = (vendorId, preferredId) => {
      const listEl = document.getElementById("doc-lbl-opt-products");
      if (!listEl) return;
      const items = itemsForVendor(vendorId);
      if (items.length === 0) return;
      const match = items.find((i) => i.id === preferredId) || items[0];
      selectedPreset = match.id;
      listEl.replaceChildren();
      for (const item of items) {
        const li = document.createElement("li");
        li.role = "option";
        li.dataset.presetId = item.id;
        li.textContent = item.code ? (item.code + " — " + item.cols + "×" + item.rows) : item.name;
        const on = item.id === selectedPreset;
        li.classList.toggle("active", on);
        li.setAttribute("aria-selected", on ? "true" : "false");
        li.addEventListener("click", () => {
          selectedPreset = item.id;
          for (const sib of listEl.querySelectorAll("li")) {
            const cur = sib.dataset.presetId === selectedPreset;
            sib.classList.toggle("active", cur);
            sib.setAttribute("aria-selected", cur ? "true" : "false");
          }
          syncSpecBox(item);
        });
        listEl.appendChild(li);
      }
      syncSpecBox(match);
    };

    document.getElementById("doc-lbl-opt-vendor")?.addEventListener("change", () => {
      renderProductList(kit.val("doc-lbl-opt-vendor") || "formtec", "");
    });

    document.getElementById("doc-lbl-opt-products")?.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
      ev.preventDefault();
      const listEl = document.getElementById("doc-lbl-opt-products");
      const opts = Array.from(listEl?.querySelectorAll("li") || []);
      const idx = opts.findIndex((o) => o.dataset.presetId === selectedPreset);
      const next = ev.key === "ArrowDown" ? Math.min(opts.length - 1, idx + 1) : Math.max(0, idx - 1);
      opts[next]?.click();
    });

    document.getElementById("btn-doc-lbl-opt-details")?.addEventListener("click", () => {
      const settings = readSettings().label;
      const spec = resolveLabelSpec(selectedPreset, settings.custom, settings.customList);
      openDetails("edit", spec, (savedId) => {
        kit.setSelect("doc-lbl-opt-vendor", "custom");
        renderProductList("custom", savedId);
      });
    });

    document.getElementById("btn-doc-lbl-opt-new")?.addEventListener("click", () => {
      const settings = readSettings().label;
      openDetails("new", settings.custom, (savedId) => {
        kit.setSelect("doc-lbl-opt-vendor", "custom");
        renderProductList("custom", savedId);
      });
    });

    document.getElementById("btn-doc-lbl-opt-delete")?.addEventListener("click", () => {
      if (!selectedPreset.startsWith("custom-")) return;
      const current = readSettings().label;
      const nextList = (current.customList || []).filter((c) => c.id !== selectedPreset);
      writeSettings({
        label: {
          ...current,
          preset: "custom",
          customList: nextList,
        },
      });
      renderProductList("custom", "custom");
    });

    document.getElementById("btn-doc-lbl-opt-ok")?.addEventListener("click", () => {
      const current = readSettings().label;
      writeSettings({
        label: {
          ...current,
          printerType: document.getElementById("doc-lbl-printer-cont")?.checked ? "continuous" : "page",
          tray: kit.val("doc-lbl-opt-tray") || "auto",
          vendor: kit.val("doc-lbl-opt-vendor") || "formtec",
          preset: selectedPreset,
        },
      });
      kit.closeDialog("doc-label-options-dialog");
      onSaved?.();
    });

    return (callback) => {
      onSaved = callback || null;
      const settings = readSettings().label;
      const cont = document.getElementById("doc-lbl-printer-cont");
      const page = document.getElementById("doc-lbl-printer-page");
      if (cont) cont.checked = settings.printerType === "continuous";
      if (page) page.checked = settings.printerType !== "continuous";
      kit.setSelect("doc-lbl-opt-tray", settings.tray);
      const spec = resolveLabelSpec(settings.preset, settings.custom, settings.customList);
      const vendor = spec.vendor || settings.vendor || "formtec";
      kit.setSelect("doc-lbl-opt-vendor", vendor);
      renderProductList(vendor, spec.id);
      kit.openDialog("doc-label-options-dialog");
    };
  }

  // ---- 봉투 및 레이블 대화상자 (`#doc-envelope-label-dialog`)

  function installEnvelopeLabelDialog(env0, openEnvOpts, openLblOpts) {
    const document = env0.document;
    hydrate(document, "doc-envelope-label-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;
    let activeTab = "envelope";

    kit.fillOptions("doc-env-size", ENVELOPE_SIZES.map((item) => [item.id, item.name]));
    const syncHiddenLabelOptions = () => {
      const settings = readSettings().label;
      const opts = [
        ...LABEL_PRESETS.map((item) => [item.id, item.name]),
        ["custom", "사용자 지정…"],
        ...(settings.customList || []).map((c) => [c.id, c.name]),
      ];
      kit.fillOptions("doc-lbl-preset", opts);
    };

    const syncEnvelopeCards = () => {
      const settings = readSettings().envelope;
      const omit = kit.checked("doc-env-omit-from");
      const fromArea = document.getElementById("doc-env-from");
      if (fromArea) fromArea.disabled = omit;
      const prevBtn = document.getElementById("btn-doc-env-preview-open");
      if (prevBtn) {
        prevBtn.replaceChildren(buildEnvelopePreviewSvg(document, {
          ...settings,
          omitFrom: omit,
          sizeId: kit.val("doc-env-size") || settings.size,
        }));
      }
      const feedBtn = document.getElementById("btn-doc-env-feed-open");
      if (feedBtn) {
        feedBtn.replaceChildren(buildFeedMethodSvg(document, {
          method: settings.feedMethod,
          face: settings.feedFace,
          rotate: settings.feedRotate,
        }));
      }
    };

    const syncLabelSummary = () => {
      const settings = readSettings().label;
      const presetId = kit.val("doc-lbl-preset") || settings.preset;
      const spec = resolveLabelSpec(presetId, settings.custom, settings.customList);
      const vEl = document.getElementById("doc-lbl-summary-vendor");
      const tEl = document.getElementById("doc-lbl-summary-type");
      if (vEl) vEl.textContent = vendorName(spec.vendor) + ", " + (spec.code || spec.name);
      if (tEl) tEl.textContent = (spec.type || "주소 레이블") + " (" + spec.cols + "×" + spec.rows + ")";
      const prevBtn = document.getElementById("btn-doc-lbl-preview-open");
      if (prevBtn) prevBtn.replaceChildren(buildLabelCardPreviewSvg(document, spec));
      const rowIn = document.getElementById("doc-lbl-single-row");
      const colIn = document.getElementById("doc-lbl-single-col");
      if (rowIn) rowIn.max = String(spec.rows);
      if (colIn) colIn.max = String(spec.cols);
    };

    const syncLabelMode = () => {
      const single = Boolean(document.getElementById("doc-lbl-mode-single")?.checked);
      const rowIn = document.getElementById("doc-lbl-single-row");
      const colIn = document.getElementById("doc-lbl-single-col");
      if (rowIn) rowIn.disabled = !single;
      if (colIn) colIn.disabled = !single;
    };

    const loadForm = () => {
      syncHiddenLabelOptions();
      const settings = readSettings();
      kit.setVal("doc-env-to", settings.envelope.to);
      kit.setVal("doc-env-from", settings.envelope.from);
      kit.setSelect("doc-env-size", settings.envelope.size);
      kit.setChecked("doc-env-omit-from", settings.envelope.omitFrom);
      kit.setVal("doc-lbl-text", settings.label.text);
      kit.setChecked("doc-lbl-use-return", settings.label.useReturn);
      const fullRadio = document.getElementById("doc-lbl-mode-full");
      const singleRadio = document.getElementById("doc-lbl-mode-single");
      if (fullRadio) fullRadio.checked = settings.label.mode !== "single";
      if (singleRadio) singleRadio.checked = settings.label.mode === "single";
      kit.setVal("doc-lbl-single-row", String(settings.label.singleRow));
      kit.setVal("doc-lbl-single-col", String(settings.label.singleCol));
      kit.setSelect("doc-lbl-preset", settings.label.preset);
      syncEnvelopeCards();
      syncLabelSummary();
      syncLabelMode();
    };

    const saveEnvelopeForm = () => {
      const current = readSettings().envelope;
      writeSettings({
        envelope: {
          ...current,
          to: kit.val("doc-env-to"),
          from: kit.val("doc-env-from"),
          size: kit.val("doc-env-size") || current.size,
          omitFrom: kit.checked("doc-env-omit-from"),
        },
      });
    };

    const saveLabelForm = (preset) => {
      const current = readSettings().label;
      writeSettings({
        label: {
          ...current,
          text: kit.val("doc-lbl-text"),
          useReturn: kit.checked("doc-lbl-use-return"),
          mode: document.getElementById("doc-lbl-mode-single")?.checked ? "single" : "full",
          singleRow: intIn(kit.val("doc-lbl-single-row"), [1, 20], 1),
          singleCol: intIn(kit.val("doc-lbl-single-col"), [1, 10], 1),
          preset: preset || current.preset,
        },
      });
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
      const okBtn = document.getElementById("btn-doc-env-lbl-ok");
      if (envPane) envPane.hidden = activeTab !== "envelope";
      if (lblPane) lblPane.hidden = activeTab !== "label";
      if (okBtn) okBtn.textContent = activeTab === "envelope" ? "문서에 추가" : "새 문서";
    };

    for (const btn of document.querySelectorAll("#doc-envelope-label-dialog .dialog-tab")) {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    }
    document.getElementById("doc-env-omit-from")?.addEventListener("change", syncEnvelopeCards);
    document.getElementById("doc-lbl-mode-full")?.addEventListener("change", () => {
      const s = document.getElementById("doc-lbl-mode-single");
      if (s && document.getElementById("doc-lbl-mode-full")?.checked) s.checked = false;
      syncLabelMode();
    });
    document.getElementById("doc-lbl-mode-single")?.addEventListener("change", () => {
      const f = document.getElementById("doc-lbl-mode-full");
      if (f && document.getElementById("doc-lbl-mode-single")?.checked) f.checked = false;
      syncLabelMode();
    });
    document.getElementById("doc-lbl-use-return")?.addEventListener("change", () => {
      if (kit.checked("doc-lbl-use-return")) {
        const ret = kit.val("doc-env-from") || readSettings().envelope.from;
        if (ret) kit.setVal("doc-lbl-text", ret);
      }
    });

    const onEnvOptsSaved = () => {
      const settings = readSettings().envelope;
      kit.setSelect("doc-env-size", settings.size);
      syncEnvelopeCards();
    };
    const onLblOptsSaved = () => {
      syncHiddenLabelOptions();
      const settings = readSettings().label;
      kit.setSelect("doc-lbl-preset", settings.preset);
      syncLabelSummary();
    };

    document.getElementById("btn-doc-env-preview-open")?.addEventListener("click", () => {
      saveEnvelopeForm();
      openEnvOpts("envelope", onEnvOptsSaved);
    });
    document.getElementById("btn-doc-env-feed-open")?.addEventListener("click", () => {
      saveEnvelopeForm();
      openEnvOpts("printing", onEnvOptsSaved);
    });
    document.getElementById("btn-doc-lbl-preview-open")?.addEventListener("click", () => {
      saveLabelForm(kit.val("doc-lbl-preset"));
      openLblOpts(onLblOptsSaved);
    });
    document.getElementById("btn-doc-env-lbl-options")?.addEventListener("click", () => {
      if (activeTab === "envelope") {
        saveEnvelopeForm();
        openEnvOpts("envelope", onEnvOptsSaved);
      } else {
        saveLabelForm(kit.val("doc-lbl-preset"));
        openLblOpts(onLblOptsSaved);
      }
    });

    const readSingleModeOpts = (spec) => {
      const mode = document.getElementById("doc-lbl-mode-single")?.checked ? "single" : "full";
      if (mode !== "single") return { ok: true, modeOpts: { mode: "full", singleRow: 1, singleCol: 1 } };
      const r = intIn(kit.val("doc-lbl-single-row"), [1, spec.rows], 0);
      const c = intIn(kit.val("doc-lbl-single-col"), [1, spec.cols], 0);
      if (!r || !c) {
        return { ok: false, error: "행(1~" + spec.rows + ")과 열(1~" + spec.cols + ") 범위를 확인하세요." };
      }
      return { ok: true, modeOpts: { mode: "single", singleRow: r, singleCol: c } };
    };

    document.getElementById("btn-doc-env-lbl-ok")?.addEventListener("click", () => {
      if (activeTab === "envelope") {
        const current = readSettings().envelope;
        const sizeId = kit.val("doc-env-size") || current.size;
        insertEnvelope(env, kit.val("doc-env-to"), kit.val("doc-env-from"), sizeId, {
          ...current,
          omitFrom: kit.checked("doc-env-omit-from"),
        });
        saveEnvelopeForm();
      } else {
        const current = readSettings().label;
        const presetId = kit.val("doc-lbl-preset") || current.preset || "2x5";
        const spec = resolveLabelSpec(presetId, current.custom, current.customList);
        const modeCheck = readSingleModeOpts(spec);
        if (!modeCheck.ok) {
          kit.note("doc-env-lbl-status", modeCheck.error);
          return;
        }
        insertLabels(env, kit.val("doc-lbl-text"), presetId, current.custom, modeCheck.modeOpts);
        saveLabelForm(presetId);
      }
      kit.closeDialog("doc-envelope-label-dialog");
    });

    document.getElementById("btn-doc-env-lbl-print")?.addEventListener("click", async () => {
      kit.note("doc-env-lbl-status", "");
      if (activeTab === "envelope") {
        const current = readSettings().envelope;
        const sizeId = kit.val("doc-env-size") || current.size;
        const { box, preset } = buildEnvelopeElement(document, {
          ...current,
          toText: kit.val("doc-env-to"),
          fromText: kit.val("doc-env-from"),
          sizeId,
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
        const current = readSettings().label;
        const presetId = kit.val("doc-lbl-preset") || current.preset || "2x5";
        const spec = resolveLabelSpec(presetId, current.custom, current.customList);
        const modeCheck = readSingleModeOpts(spec);
        if (!modeCheck.ok) {
          kit.note("doc-env-lbl-status", modeCheck.error);
          return;
        }
        const table = buildLabelSheetElement(document, kit.val("doc-lbl-text"), spec, modeCheck.modeOpts);
        const ok = await printMailingsNode(document, table, {
          widthMm: spec.pageWidthMm || 210,
          heightMm: spec.pageHeightMm || 297,
          marginMm: spec.marginMm ?? 10,
        });
        if (!ok) {
          kit.note("doc-env-lbl-status", "인쇄를 시작하지 못했습니다");
          return;
        }
        saveLabelForm(presetId);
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

  // ---- Mail Merge Context Helpers (for live preview & Match Fields)

  function getLiveMergeRecords() {
    const ctx = host.__CONSORSOFFICE_DOC_MAILMERGE_UI__?.getContext?.();
    if (ctx && Array.isArray(ctx.records) && ctx.records.length > 0) {
      return {
        records: ctx.records,
        columns: Array.isArray(ctx.columns) ? ctx.columns : Object.keys(ctx.records[0] || {}),
      };
    }
    return {
      records: [SAMPLE_RECORD],
      columns: Object.keys(SAMPLE_RECORD),
    };
  }

  // ---- 필드 일치 (`#doc-match-fields-dialog`)

  function installMatchFieldsDialog(env0) {
    const document = env0.document;
    hydrate(document, "doc-match-fields-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let onSaved = null;

    const populateCombos = () => {
      const { columns } = getLiveMergeRecords();
      const settings = readSettings().addressBlock;
      const defaults = ["성명", "성", "이름", "호칭", "기관명", "회사", "주소", "주소 2", "구/군/시", "시/도", "우편번호", "국가"];
      const allCols = [...new Set([...columns, ...defaults, ...Object.values(settings.matchFields || {}).filter(Boolean)])];
      const opts = [["", "(일치하지 않음)"], ...allCols.map((c) => [c, c])];
      for (const def of MATCH_FIELD_DEFS) {
        kit.fillOptions(def.id, opts);
        const cur = settings.matchFields?.[def.key] ?? "";
        kit.setSelect(def.id, allCols.includes(cur) ? cur : "");
      }
      kit.setChecked("doc-match-remember", settings.rememberMatch);
    };

    document.getElementById("btn-doc-match-ok")?.addEventListener("click", () => {
      const current = readSettings();
      const nextMatch = {};
      for (const def of MATCH_FIELD_DEFS) nextMatch[def.key] = kit.val(def.id) || "";
      const mapName = nextMatch.first || nextMatch.last || current.addressBlock.mapName || "성명";
      const mapOrg = nextMatch.org || current.addressBlock.mapOrg || "기관명";
      const mapAddr = nextMatch.addr1 || current.addressBlock.mapAddr || "주소";
      const mapZip = nextMatch.zip || current.addressBlock.mapZip || "우편번호";
      writeSettings({
        addressBlock: {
          ...current.addressBlock,
          mapName,
          mapOrg,
          mapAddr,
          mapZip,
          matchFields: nextMatch,
          rememberMatch: kit.checked("doc-match-remember"),
        },
        greeting: {
          ...current.greeting,
          field: mapName,
        },
      });
      kit.closeDialog("doc-match-fields-dialog");
      onSaved?.();
    });

    return (callback) => {
      onSaved = callback || null;
      populateCombos();
      kit.openDialog("doc-match-fields-dialog");
    };
  }

  // ---- 주소 블록 삽입 (`#doc-address-block-dialog`)

  function installAddressBlockDialog(env0, openMatch) {
    const document = env0.document;
    hydrate(document, "doc-address-block-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;
    let selectedNameFormat = "full";
    let previewIdx = 0;

    const renderNameFormats = () => {
      const list = document.getElementById("doc-addr-name-formats");
      if (!list) return;
      list.replaceChildren();
      for (const item of ADDRESS_NAME_FORMATS) {
        const li = document.createElement("li");
        li.role = "option";
        li.dataset.nameFormat = item.id;
        li.textContent = item.label;
        const on = item.id === selectedNameFormat;
        li.classList.toggle("active", on);
        li.setAttribute("aria-selected", on ? "true" : "false");
        li.addEventListener("click", () => {
          selectedNameFormat = item.id;
          for (const sib of list.querySelectorAll("li")) {
            const cur = sib.dataset.nameFormat === selectedNameFormat;
            sib.classList.toggle("active", cur);
            sib.setAttribute("aria-selected", cur ? "true" : "false");
          }
          syncPreview();
        });
        list.appendChild(li);
      }
    };

    const selectedCountryMode = () => {
      if (document.getElementById("doc-addr-country-none")?.checked) return "none";
      if (document.getElementById("doc-addr-country-always")?.checked) return "always";
      return "diff";
    };

    const syncControlsState = () => {
      const incAddr = kit.checked("doc-addr-inc-addr");
      const mode = selectedCountryMode();
      for (const id of ["doc-addr-country-none", "doc-addr-country-always", "doc-addr-country-diff"]) {
        const el = document.getElementById(id);
        if (el) el.disabled = !incAddr;
      }
      const countrySel = document.getElementById("doc-addr-country");
      if (countrySel) countrySel.disabled = !incAddr || mode !== "diff";
    };

    const formatPreviewName = (rec, fName, match) => {
      const full = String(rec[fName] ?? rec.성명 ?? "").trim() || ("{{" + fName + "}}");
      const title = String(rec[match.title || "호칭"] ?? rec.호칭 ?? "").trim();
      const last = String(rec[match.last || "성"] ?? rec.성 ?? full.slice(0, 1)).trim();
      if (selectedNameFormat === "title_full") return title ? title + " " + full : full;
      if (selectedNameFormat === "full_title") return title ? full + " " + title : full;
      if (selectedNameFormat === "last_title") return title ? last + " " + title : full;
      if (selectedNameFormat === "mr_full") return full + " 님";
      if (selectedNameFormat === "full_formal") return full + " 귀하";
      return full;
    };

    const buildLines = () => {
      const lines = [];
      const settings = readSettings().addressBlock;
      const fName = kit.val("doc-addr-map-name").trim() || settings.mapName || "성명";
      const fOrg = kit.val("doc-addr-map-org").trim() || settings.mapOrg || "기관명";
      const fAddr = kit.val("doc-addr-map-addr").trim() || settings.mapAddr || "주소";
      const fZip = kit.val("doc-addr-map-zip").trim() || settings.mapZip || "우편번호";
      const fTitle = settings.matchFields?.title || "";
      const fCountry = settings.matchFields?.country || "";
      if (kit.checked("doc-addr-inc-name")) {
        if (selectedNameFormat === "mr_full") lines.push("{{" + fName + "}} 님");
        else if (selectedNameFormat === "full_formal") lines.push("{{" + fName + "}} 귀하");
        else if (selectedNameFormat === "title_full" && fTitle) lines.push("{{" + fTitle + "}} {{" + fName + "}}");
        else if (selectedNameFormat === "full_title" && fTitle) lines.push("{{" + fName + "}} {{" + fTitle + "}}");
        else lines.push("{{" + fName + "}}");
      }
      if (kit.checked("doc-addr-inc-org")) lines.push("{{" + fOrg + "}}");
      if (kit.checked("doc-addr-inc-addr")) {
        lines.push("{{" + fAddr + "}} ({{" + fZip + "}})");
        if (selectedCountryMode() === "always" && fCountry) lines.push("{{" + fCountry + "}}");
      }
      return lines;
    };

    const syncPreview = () => {
      syncControlsState();
      const { records } = getLiveMergeRecords();
      previewIdx = Math.max(0, Math.min(records.length - 1, previewIdx));
      const counter = document.getElementById("doc-addr-rec-num");
      if (counter) counter.textContent = String(previewIdx + 1);
      const rec = records[previewIdx] || SAMPLE_RECORD;
      const settings = readSettings().addressBlock;
      const match = settings.matchFields || {};
      const fName = kit.val("doc-addr-map-name").trim() || settings.mapName || "성명";
      const fOrg = kit.val("doc-addr-map-org").trim() || settings.mapOrg || "기관명";
      const fAddr = kit.val("doc-addr-map-addr").trim() || settings.mapAddr || "주소";
      const fZip = kit.val("doc-addr-map-zip").trim() || settings.mapZip || "우편번호";
      const out = [];
      if (kit.checked("doc-addr-inc-name")) out.push(formatPreviewName(rec, fName, match));
      if (kit.checked("doc-addr-inc-org")) {
        const org = String(rec[fOrg] ?? "").trim();
        if (org) out.push(org);
      }
      if (kit.checked("doc-addr-inc-addr")) {
        const addr = String(rec[fAddr] ?? "").trim();
        const zip = String(rec[fZip] ?? "").trim();
        if (addr || zip) out.push(zip ? addr + " (" + zip + ")" : addr);
        const ctry = String(rec[match.country || "국가"] ?? "").trim();
        const mode = selectedCountryMode();
        if (ctry && (mode === "always" || (mode === "diff" && ctry !== kit.val("doc-addr-country")))) {
          out.push(ctry);
        }
      }
      const prev = document.getElementById("doc-addr-preview");
      if (prev) prev.textContent = out.length > 0 ? out.join("\n") : buildLines().join("\n");
    };

    const loadForm = () => {
      const settings = readSettings().addressBlock;
      selectedNameFormat = settings.nameFormat;
      kit.setChecked("doc-addr-inc-name", settings.includeName);
      kit.setChecked("doc-addr-inc-org", settings.includeOrg);
      kit.setChecked("doc-addr-inc-addr", settings.includeAddr);
      kit.setChecked("doc-addr-dest-format", settings.destFormat);
      const rNone = document.getElementById("doc-addr-country-none");
      const rAlways = document.getElementById("doc-addr-country-always");
      const rDiff = document.getElementById("doc-addr-country-diff");
      if (rNone) rNone.checked = settings.countryMode === "none";
      if (rAlways) rAlways.checked = settings.countryMode === "always";
      if (rDiff) rDiff.checked = settings.countryMode !== "none" && settings.countryMode !== "always";
      kit.setSelect("doc-addr-country", settings.country);
      kit.setVal("doc-addr-map-name", settings.mapName);
      kit.setVal("doc-addr-map-org", settings.mapOrg);
      kit.setVal("doc-addr-map-addr", settings.mapAddr);
      kit.setVal("doc-addr-map-zip", settings.mapZip);
      renderNameFormats();
    };

    const saveForm = () => {
      const current = readSettings().addressBlock;
      writeSettings({
        addressBlock: {
          ...current,
          includeName: kit.checked("doc-addr-inc-name"),
          nameFormat: selectedNameFormat,
          includeOrg: kit.checked("doc-addr-inc-org"),
          includeAddr: kit.checked("doc-addr-inc-addr"),
          countryMode: selectedCountryMode(),
          country: kit.val("doc-addr-country") || "대한민국",
          destFormat: kit.checked("doc-addr-dest-format"),
          mapName: kit.val("doc-addr-map-name"),
          mapOrg: kit.val("doc-addr-map-org"),
          mapAddr: kit.val("doc-addr-map-addr"),
          mapZip: kit.val("doc-addr-map-zip"),
        },
      });
    };

    for (const id of [
      "doc-addr-inc-name", "doc-addr-inc-org", "doc-addr-inc-addr", "doc-addr-dest-format",
      "doc-addr-country-none", "doc-addr-country-always", "doc-addr-country-diff", "doc-addr-country",
      "doc-addr-map-name", "doc-addr-map-org", "doc-addr-map-addr", "doc-addr-map-zip",
    ]) {
      document.getElementById(id)?.addEventListener("input", syncPreview);
      document.getElementById(id)?.addEventListener("change", syncPreview);
    }

    document.getElementById("btn-doc-addr-first")?.addEventListener("click", () => { previewIdx = 0; syncPreview(); });
    document.getElementById("btn-doc-addr-prev")?.addEventListener("click", () => { previewIdx = Math.max(0, previewIdx - 1); syncPreview(); });
    document.getElementById("btn-doc-addr-next")?.addEventListener("click", () => {
      const { records } = getLiveMergeRecords();
      previewIdx = Math.min(records.length - 1, previewIdx + 1);
      syncPreview();
    });
    document.getElementById("btn-doc-addr-last")?.addEventListener("click", () => {
      const { records } = getLiveMergeRecords();
      previewIdx = Math.max(0, records.length - 1);
      syncPreview();
    });

    document.getElementById("btn-doc-addr-match")?.addEventListener("click", () => {
      openMatch(() => {
        const s = readSettings().addressBlock;
        kit.setVal("doc-addr-map-name", s.mapName);
        kit.setVal("doc-addr-map-org", s.mapOrg);
        kit.setVal("doc-addr-map-addr", s.mapAddr);
        kit.setVal("doc-addr-map-zip", s.mapZip);
        syncPreview();
      });
    });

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
      previewIdx = 0;
      loadForm();
      kit.note("doc-addr-status", "");
      syncPreview();
      kit.openDialog("doc-address-block-dialog");
    };
  }

  // ---- 인사말 삽입 (`#doc-greeting-dialog`)

  function installGreetingDialog(env0, openMatch) {
    const document = env0.document;
    hydrate(document, "doc-greeting-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;
    let previewIdx = 0;

    const syncPreview = () => {
      const { records } = getLiveMergeRecords();
      previewIdx = Math.max(0, Math.min(records.length - 1, previewIdx));
      const counter = document.getElementById("doc-greet-rec-num");
      if (counter) counter.textContent = String(previewIdx + 1);
      const rec = records[previewIdx] || SAMPLE_RECORD;
      const pre = kit.val("doc-greet-prefix");
      const nameFmt = kit.val("doc-greet-name-fmt") || "full";
      const suf = kit.val("doc-greet-suffix");
      const fld = kit.val("doc-greet-field").trim() || "성명";
      const fallback = kit.val("doc-greet-fallback").trim() || "고객님께,";
      const rawName = String(rec[fld] ?? "").trim();
      const prev = document.getElementById("doc-greet-preview");
      if (!prev) return;
      if (!rawName) {
        prev.textContent = fallback;
        return;
      }
      const match = readSettings().addressBlock.matchFields || {};
      const title = String(rec[match.title || "호칭"] ?? rec.호칭 ?? "").trim();
      const last = String(rec[match.last || "성"] ?? rec.성 ?? rawName.slice(0, 1)).trim();
      let display = rawName;
      if (nameFmt === "title_full" && title) display = title + " " + rawName;
      else if (nameFmt === "last_title" && title) display = last + " " + title;
      prev.textContent = (pre ? pre + " " : "") + display + suf;
    };

    const loadForm = () => {
      const settings = readSettings().greeting;
      kit.setSelect("doc-greet-prefix", settings.prefix);
      kit.setSelect("doc-greet-name-fmt", settings.nameFormat);
      kit.setVal("doc-greet-field", settings.field);
      kit.setSelect("doc-greet-suffix", settings.suffix);
      kit.setVal("doc-greet-fallback", settings.fallback);
    };

    for (const id of ["doc-greet-prefix", "doc-greet-name-fmt", "doc-greet-suffix", "doc-greet-fallback"]) {
      document.getElementById(id)?.addEventListener("input", syncPreview);
      document.getElementById(id)?.addEventListener("change", syncPreview);
    }

    document.getElementById("btn-doc-greet-first")?.addEventListener("click", () => { previewIdx = 0; syncPreview(); });
    document.getElementById("btn-doc-greet-prev")?.addEventListener("click", () => { previewIdx = Math.max(0, previewIdx - 1); syncPreview(); });
    document.getElementById("btn-doc-greet-next")?.addEventListener("click", () => {
      const { records } = getLiveMergeRecords();
      previewIdx = Math.min(records.length - 1, previewIdx + 1);
      syncPreview();
    });
    document.getElementById("btn-doc-greet-last")?.addEventListener("click", () => {
      const { records } = getLiveMergeRecords();
      previewIdx = Math.max(0, records.length - 1);
      syncPreview();
    });

    document.getElementById("btn-doc-greet-match")?.addEventListener("click", () => {
      openMatch(() => {
        const s = readSettings().greeting;
        kit.setVal("doc-greet-field", s.field);
        syncPreview();
      });
    });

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
          nameFormat: kit.val("doc-greet-name-fmt") || "full",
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
      previewIdx = 0;
      loadForm();
      syncPreview();
      kit.openDialog("doc-greeting-dialog");
    };
  }

  // ---- 규칙 (`#doc-mail-rules-dialog`)

  function installRulesDialog(env0) {
    const document = env0.document;
    hydrate(document, "doc-mail-rules-dialog");
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    const sectionIds = {
      cond: "doc-rule-cond-row",
      trueText: "doc-rule-true-row",
      falseText: "doc-rule-false-row",
      bookmark: "doc-rule-bookmark-row",
      prompt: "doc-rule-prompt-row",
      askDefault: "doc-rule-default-row",
      askOnce: "doc-rule-ask-once-row",
      bookmarkText: "doc-rule-bookmark-text-row",
      format: "doc-rule-format-row",
    };

    const showSections = (visible) => {
      for (const [key, id] of Object.entries(sectionIds)) {
        const el = document.getElementById(id);
        if (el) el.hidden = !visible.includes(key);
      }
    };

    const syncCompareEnabled = () => {
      const op = kit.val("doc-rule-op") || "==";
      const cmp = document.getElementById("doc-rule-compare");
      if (cmp) cmp.disabled = op === "empty" || op === "notEmpty";
    };

    const syncRuleRows = () => {
      const kind = kit.val("doc-rule-kind") || "if";
      const defLabel = document.getElementById("doc-rule-default-label");
      if (kind === "if") {
        showSections(["cond", "trueText", "falseText"]);
      } else if (kind === "skipif" || kind === "nextif") {
        showSections(["cond"]);
      } else if (kind === "ask") {
        if (defLabel) defLabel.textContent = "기본 책갈피 텍스트:";
        showSections(["bookmark", "prompt", "askDefault", "askOnce"]);
      } else if (kind === "fill") {
        if (defLabel) defLabel.textContent = "기본 채우기 텍스트:";
        showSections(["prompt", "askDefault", "askOnce"]);
      } else if (kind === "mergerec" || kind === "mergeseq") {
        showSections(["format"]);
      } else if (kind === "setbookmark") {
        showSections(["bookmark", "bookmarkText"]);
      } else {
        showSections([]);
      }
      syncCompareEnabled();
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
      kit.setChecked("doc-rule-ask-once", settings.askOnce);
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
          askOnce: kit.checked("doc-rule-ask-once"),
          bookmarkText: kit.val("doc-rule-bookmark-text"),
          format: kit.val("doc-rule-format"),
        },
      });
    };

    document.getElementById("doc-rule-kind")?.addEventListener("change", syncRuleRows);
    document.getElementById("doc-rule-op")?.addEventListener("change", syncCompareEnabled);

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
      const askOnce = kit.checked("doc-rule-ask-once");
      const bookmarkText = cleanRulePart(kit.val("doc-rule-bookmark-text"));
      const format = cleanRulePart(kit.val("doc-rule-format")).trim();
      let token = "{{NEXT}}";
      if (kind === "if") token = `{{IF:${fld}|${op}|${cmp}|${tTxt}|${fTxt}}}`;
      else if (kind === "skipif") token = `{{SKIPIF:${fld}|${op}|${cmp}}}`;
      else if (kind === "nextif") token = `{{NEXTIF:${fld}|${op}|${cmp}}}`;
      else if (kind === "ask") token = askOnce ? `{{ASK:${bookmark}|${prompt}|${askDefault}|once}}` : `{{ASK:${bookmark}|${prompt}|${askDefault}}}`;
      else if (kind === "fill") token = askOnce ? `{{FILLIN:${prompt}|${askDefault}|once}}` : `{{FILLIN:${prompt}|${askDefault}}}`;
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

  let openEnvOpts = null;
  let openLblDetails = null;
  let openLblOpts = null;
  let openEnvLbl = null;
  let openMatch = null;
  let openAddr = null;
  let openGreet = null;
  let openRules = null;

  const ensureSubDialogs = (env) => {
    openEnvOpts ??= installEnvelopeOptionsDialog(env);
    openLblDetails ??= installLabelDetailsDialog(env);
    openLblOpts ??= installLabelOptionsDialog(env, openLblDetails);
    openMatch ??= installMatchFieldsDialog(env);
  };

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("doc-envelopes", (env) => {
    ensureSubDialogs(env);
    openEnvLbl ??= installEnvelopeLabelDialog(env, openEnvOpts, openLblOpts);
    openEnvLbl(env, "envelope");
  });
  commands?.register("doc-labels", (env) => {
    ensureSubDialogs(env);
    openEnvLbl ??= installEnvelopeLabelDialog(env, openEnvOpts, openLblOpts);
    openEnvLbl(env, "label");
  });
  commands?.register("doc-address-block", (env) => {
    ensureSubDialogs(env);
    openAddr ??= installAddressBlockDialog(env, openMatch);
    openAddr(env);
  });
  commands?.register("doc-greeting-line", (env) => {
    ensureSubDialogs(env);
    openGreet ??= installGreetingDialog(env, openMatch);
    openGreet(env);
  });
  commands?.register("doc-mail-rules", (env) => {
    ensureSubDialogs(env);
    openRules ??= installRulesDialog(env);
    openRules(env);
  });

  host.__CONSORSOFFICE_DOC_MAILINGS__ = {
    STORAGE_KEY,
    ENVELOPE_SIZES,
    LABEL_VENDORS,
    LABEL_PRESETS,
    CUSTOM_LABEL_DEFAULTS,
    CUSTOM_LABEL_LIMITS,
    ADDRESS_NAME_FORMATS,
    readSettings,
    writeSettings,
    resolveLabelSpec,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
