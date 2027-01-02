(function (host) {
  "use strict";

  // Workspace session guard: local autosave/restore of the undo snapshot (SSOT shared with
  // ribbon-history.js), dirty tracking with a conditional beforeunload prompt, registry-driven
  // keyboard dispatch, per-module toolbar context, selection-aware clipboard and bootstrap
  // failure recovery.
  const AUTOSAVE_STORAGE_KEY = "consorsoffice.workspace.autosave.v1";
  const AUTOSAVE_SCHEMA_VERSION = 1;
  const AUTOSAVE_DEBOUNCE_MS = 1200;
  // The same seven-day recovery lifetime the start screen list and the desktop store enforce.
  const RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Workbooks above this many cells are not autosaved: fingerprinting/serializing them would stall
// typing and exceed the browser storage quota anyway (the unsaved-changes guard stays active).
const AUTOSAVE_MAX_SHEET_CELLS = 20000;
  const MAX_NODE_SPEC_DEPTH = 64;

  const ALL_MODULES = ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"];
  const DOC_MODULES = ["DOC", "HWP"];
  const EDIT_MODULES = ["DOC", "HWP", "SHEET", "SLIDE"];
  const DOC_SHEET_MODULES = ["DOC", "HWP", "SHEET"];
  const RIBBON_MODULES = ["DOC", "HWP", "SHEET", "SLIDE", "PDF"];
  // Menu commands that are the suffix of a ribbon command id (`<module>-<suffix>`, ribbon-catalog).
  const RIBBON_SUFFIX_COMMANDS = [
    "home-bold", "home-italic", "home-underline", "home-style",
    "insert-table", "insert-chart", "insert-shape", "insert-link",
    "layout-paper", "layout-orientation", "layout-columns", "layout-margins",
    "data-autosum", "data-fn-browser", "data-sort", "data-validation",
    "review-track", "review-comment", "review-verify", "review-stats",
    "view-split", "view-theme", "view-zoom",
  ];
  // Module-specific ribbon commands are only enabled in their own module.
  const MODULE_SPECIFIC_COMMANDS = Object.fromEntries([
    ["doc", "DOC", ["toc", "toc-update", "page-break", "footnote", "mailmerge", "tableformula"]],
    ["hwp", "HWP", ["header", "field", "border", "manuscript"]],
    ["sheet", "SHEET", ["pivot", "chart", "condfmt", "freeze"]],
    ["slide", "SLIDE", ["master", "snap", "transition", "presenter"]],
    ["pdf", "PDF", ["highlight", "rotate", "splitmerge", "tooffice"]],
  ].flatMap(([prefix, mod, names]) => names.map((name) => [`${prefix}-mod-${name}`, [mod]])));
  // Studio menu/toolbar command -> modules where it has a real effect (default: DOC/HWP only).
  const STUDIO_COMMAND_MODULES = {
    "studio-save": ALL_MODULES, "studio-save-as": ALL_MODULES, "studio-undo": ALL_MODULES, "studio-redo": ALL_MODULES,
    palette: ALL_MODULES, "zoom-in": ALL_MODULES, "zoom-out": ALL_MODULES,
    "zoom-fit-page": [...RIBBON_MODULES, "CONV"], "zoom-fit-width": [...RIBBON_MODULES, "CONV"],
    "smart-diagnose": [...RIBBON_MODULES, "CONV"], "scrub-pii": [...RIBBON_MODULES, "CONV"],
    "security-audit": [...RIBBON_MODULES, "CONV"], "bench-run": [...RIBBON_MODULES, "CONV"],
    "view-outline": [...RIBBON_MODULES, "CONV"],
    "view-new-window": ["DOC", "SHEET", "SLIDE", "HWP", "BASE", "BOARD", "PDF"], "view-arrange-all": ["DOC", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"], "view-arrange-horizontal": ["HWP"], "view-arrange-vertical": ["HWP"], "view-arrange-cascade": ["HWP"], "view-minimize-all": ["HWP"], "view-doc-split": ["DOC"], "view-sheet-split": ["SHEET"], "view-side-by-side": ["DOC", "SHEET"], "view-sync-scroll": ["DOC", "SHEET"], "view-reset-window-pos": ["DOC", "SHEET"], "view-cascade": ["SLIDE", "BASE", "BOARD", "PDF"], "view-pdf-split": ["PDF"], "view-pdf-spreadsheet-split": ["PDF"], "view-pdf-remove-split": ["PDF"], "view-switch-windows": ["DOC", "SHEET", "SLIDE", "HWP", "BASE", "BOARD", "PDF"], "view-window-list": ["HWP"],
    "copilot-toggle": ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"],
    "copilot-inline": ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"],
    find: ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"], replace: ["DOC", "HWP", "SHEET", "SLIDE", "BASE"], print: ["DOC", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"],
    "clip-copy": [...EDIT_MODULES, "BASE", "BOARD", "PDF"], "clip-cut": [...DOC_SHEET_MODULES, "SLIDE", "BASE", "BOARD", "PDF"], "clip-paste": [...DOC_SHEET_MODULES, "SLIDE", "BASE", "BOARD", "PDF"],
    "mod-symbol": EDIT_MODULES, "doc-properties": ["DOC", "SHEET", "SLIDE"], "doc-options": ["DOC", "SHEET", "SLIDE"], "doc-encrypt": ["DOC", "SHEET", "SLIDE", "PDF"],
    "home-strike": DOC_MODULES, "home-superscript": DOC_MODULES, "home-subscript": DOC_MODULES, "font-dialog": ["DOC"],
    "insert-image": DOC_MODULES, "mod-endnote": DOC_MODULES, "review-accept-all": ["DOC"], "review-reject-all": ["DOC"], "doc-compare": ["DOC"], "doc-template-new": ["DOC"], "insert-form-control": ["DOC"],
    "table-border-bg": DOC_MODULES, "table-cell-props": DOC_MODULES, "table-col-equal": DOC_MODULES, "table-split": DOC_MODULES,
    // Every ribbon command exists for the five editing modules, so its menu item is enabled in all
    // of them (PD-098: the menu bar reaches every command the ribbon has).
    ...Object.fromEntries(RIBBON_SUFFIX_COMMANDS.map((cmd) => [cmd, RIBBON_MODULES])),
    // Theme toggle and 100% actual size also work in BASE/BOARD/CONV outside the 5 ribbon modules.
    "view-theme": ALL_MODULES, "view-zoom": ALL_MODULES,
    // A PDF page has no style, table, shape or link to apply: there these four only answer with a status line.
    ...Object.fromEntries(["insert-table", "insert-shape", "insert-link"].map((cmd) => [cmd, EDIT_MODULES])),
    "home-style": ["DOC", "HWP", "SHEET"],
    ...MODULE_SPECIFIC_COMMANDS,
  };
  const TOOLBAR_ID_COMMANDS = {
    "btn-toggle-ctrl-marks": "ctrl-marks",
    "btn-toggle-para-marks": "para-marks",
    "btn-toggle-doc-grid": "doc-grid",
  };
  const sharedCatalog = host.__CONSORSOFFICE_RIBBON_CATALOG__;
  if (sharedCatalog && Array.isArray(sharedCatalog.WORKSPACE_SHORTCUT_BINDINGS) && !sharedCatalog.WORKSPACE_SHORTCUT_BINDINGS.some((b) => b.action === "copilot-toggle")) {
    sharedCatalog.WORKSPACE_SHORTCUT_BINDINGS = Object.freeze([
      ...sharedCatalog.WORKSPACE_SHORTCUT_BINDINGS,
      { keys: "Ctrl+Shift+K", action: "copilot-toggle", modules: ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"], notPages: true },
      { keys: "Ctrl+Alt+K", action: "copilot-inline", modules: ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"] },
    ]);
  }
  const BLOCKED_SPEC_TAGS = new Set([
    "script", "iframe", "frame", "frameset", "object", "embed", "link", "meta", "style", "base",
    "form", "template", "svg", "math", "portal",
  ]);
  const URL_ATTRS = new Set(["href", "src", "action", "formaction", "xlink:href", "srcset", "poster"]);
  const CLICK_MUTATING_CONTROL_SELECTOR =
    'button, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [data-cmd], [data-studio-cmd], [data-studio-menu-cmd], [data-sheet-act], [data-ribbon-cmd], input[type="checkbox"], input[type="radio"], summary, a[href]';

  function isSafeRestoredUrl(raw) {
    if (typeof raw !== "string") return false;
    const str = raw.trim();
    if (!str) return true;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(str)) return false;
    if (str.startsWith("//") || str.startsWith("\\\\")) return false;
    const colonIdx = str.indexOf(":");
    const slashIdx = str.indexOf("/");
    const questionIdx = str.indexOf("?");
    const hashIdx = str.indexOf("#");
    if (colonIdx >= 0) {
      const firstDelim = Math.min(
        slashIdx >= 0 ? slashIdx : Infinity,
        questionIdx >= 0 ? questionIdx : Infinity,
        hashIdx >= 0 ? hashIdx : Infinity
      );
      if (colonIdx < firstDelim) {
        const scheme = str.slice(0, colonIdx).toLowerCase();
        if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") {
          return false;
        }
      }
    }
    return true;
  }

  // Commands that still apply while the embedded HWP editor is the active surface.
  // The PII scrub and security audit read the page's own (hidden) fallback DOM, not the embedded document, so they stay off here.
  const HWP_EMBED_COMMANDS = new Set([
    "studio-save", "studio-save-as", "palette", "view-theme", "print", "copilot-toggle",
    "view-new-window", "view-arrange-horizontal", "view-arrange-vertical", "view-arrange-cascade",
    "view-minimize-all", "view-switch-windows", "view-window-list",
  ]);

  // The start window has no document: only the window-level commands apply.
  const START_COMMANDS = new Set(["palette", "view-theme"]);
  function studioCommandApplies(cmd, mod) {
    if (!cmd || cmd.startsWith("module:")) return true;
    if (mod === "START") return START_COMMANDS.has(cmd);
    if (mod === "HWP_EMBED") return HWP_EMBED_COMMANDS.has(cmd);
    return (STUDIO_COMMAND_MODULES[cmd] || DOC_MODULES).includes(mod);
  }

  // Default string order (UTF-16 code units) as an explicit comparator; keeps fingerprints stable.
  function compareCodeUnits(a, b) {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  }

  function hashFingerprint(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.codePointAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return text.length.toString(36) + "-" + h.toString(36);
  }

  // Ignore serialization noise that merely viewing a pane produces (empty cells/styles/lists
  // materialized on first render, table summary attributes recomputed from cell text) so that
  // only real edits mark the workspace dirty.
  const DERIVED_DATA_KEYS = new Set(["docNum", "docAvg", "docCount"]);

  function canonicalizeObject(value, key) {
    const out = {};
    for (const k of Object.keys(value).sort(compareCodeUnits)) {
      if (key === "data" && DERIVED_DATA_KEYS.has(k)) continue;
      const c = canonicalizeContent(value[k], k);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  function canonicalizeContent(value, key) {
    if (Array.isArray(value)) {
      return value.length > 0 ? value.map((item) => canonicalizeContent(item, "") ?? null) : undefined;
    }
    if (value && typeof value === "object") return canonicalizeObject(value, key);
    return value === "" || value === null || value === false ? undefined : value;
  }

  // Form panel visibility and the selected page are view state, not edits.
  const fingerprintPdfStudio = (s) => (s && typeof s === "object" ? (({ formVisible: _fv, currentPage: _cp, ...rest }) => rest)(s) : s);

  // `workbookProtect`: the protection of the workbook (no part of a snapshot); a workbook without one adds nothing.
  function contentFingerprint(snap, workbookProtect) {
    const parts = [
      snap.docTabs, snap.sheetRowCounts, snap.sheetColumnWidths, snap.sheetRules, snap.sheetLayout, snap.workbookTheme, snap.customTableStyles, snap.cellStyles, snap.definedNames,
      snap.sheetFrozen, snap.sheetOrder, snap.calcOptions, snap.workbookProps, snap.slides, fingerprintPdfStudio(snap.pdfStudio), snap.pdfRotationDeg,
      snap.baseState, snap.boardState?.nodes, snap.boardState?.connectors,
    ];
    if (workbookProtect) parts.push(workbookProtect);
    return hashFingerprint(JSON.stringify(canonicalizeContent(parts, ""))) + "-" + sheetStoreDigest(snap.sheets);
  }

  // FNV-1a step over `text`, continuing from `h`.
  function fnvStep(h, text) {
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h;
  }

  // FNV-1a step over one UTF-16 code followed by `text`, without building a prefixed string.
  function fnvStepCode(h, code, text) {
    h = Math.imul(h ^ code, 0x01000193);
    return fnvStep(h, text);
  }

  const isBlankText = (v) => v === undefined || v === null || v === "" || v === false;

  // The hash of a style's canonical text. A frozen style object is shared by many cells and never
  // edited, so its hash is made once; the value is the same for an equal style that is not frozen.
  const NULL_STYLE_HASH = fnvStep(0x811c9dc5, "null") >>> 0;
  const frozenStyleHash = new WeakMap();
  const styleHashOf = (style) => fnvStep(0x811c9dc5, JSON.stringify(canonicalizeContent(style, "style") ?? null)) >>> 0;
  function styleDigest(style) {
    if (!style) return NULL_STYLE_HASH;
    if (!Object.isFrozen(style)) return styleHashOf(style);
    let hash = frozenStyleHash.get(style);
    if (hash === undefined) {
      hash = styleHashOf(style);
      frozenStyleHash.set(style, hash);
    }
    return hash;
  }

  // The digest part of one cell (0 for a cell that canonicalizeContent drops as empty). The plain
  // shape `{ value, formula, style? }` is hashed in place; anything else goes through the canonical form.
  function cellDigest(ref, entry, seed) {
    if (!entry || typeof entry !== "object") return 0;
    const { value, formula, style } = entry;
    let keyCount = 0;
    const proto = Object.getPrototypeOf(entry);
    if (proto === Object.prototype || proto === null) {
      for (const key in entry) {
        keyCount += 1;
        if (keyCount > 3) break;
      }
    } else {
      for (const key in entry) {
        if (Object.hasOwn(entry, key)) {
          keyCount += 1;
          if (keyCount > 3) break;
        }
      }
    }
    const plain = keyCount <= 3 && entry.link === undefined && (value === undefined || typeof value === "string") &&
      (formula === undefined || typeof formula === "string") && (style === undefined || (style && typeof style === "object"));
    let h = fnvStep(seed, ref);
    if (plain) {
      const styleHash = styleDigest(style);
      if (isBlankText(value) && isBlankText(formula) && styleHash === NULL_STYLE_HASH) return 0;
      h = fnvStepCode(h, 0, value ?? "");
      h = fnvStepCode(h, 1, formula ?? "");
      h = Math.imul(h ^ styleHash, 0x01000193);
    } else {
      const canonical = canonicalizeContent(entry, ref);
      if (canonical === undefined) return 0;
      h = fnvStepCode(h, 3, JSON.stringify(canonical));
    }
    return h >>> 0;
  }

  // Order-independent digest of a sheet store: sums of one hash per non-empty cell (a plain sum and a
  // sum of a scrambled copy), so a 100,000-row workbook needs neither a sort of its keys nor a canonical copy of itself.
  function sheetStoreDigest(sheets) {
    let lo = 0;
    let hi = 0;
    for (const name of Object.keys(sheets || {})) {
      const map = sheets[name];
      if (!map || typeof map !== "object") continue;
      const nameHash = fnvStep(0x811c9dc5, name + "\u0004");
      for (const ref in map) {
        const h = cellDigest(ref, map[ref], nameHash);
        lo = (lo + h) >>> 0;
        hi = (hi + (Math.imul(h ^ (h >>> 16), 0x85ebca6b) ^ (h >>> 13))) >>> 0;
      }
    }
    return lo.toString(36) + "." + hi.toString(36);
  }

  // Fingerprint of one module's document only (file open asks before replacing edited content).
  function moduleFingerprint(snap, mod) {
    if (mod === "SHEET") {
      const rest = [snap.sheetRowCounts, snap.sheetColumnWidths, snap.sheetRules, snap.sheetLayout, snap.workbookTheme, snap.customTableStyles, snap.cellStyles, snap.definedNames, snap.sheetFrozen, snap.sheetOrder, snap.calcOptions, snap.workbookProps];
      return hashFingerprint(JSON.stringify(canonicalizeContent(rest, ""))) + "-" + sheetStoreDigest(snap.sheets);
    }
    const parts = {
      DOC: [snap.docTabs?.DOC],
      HWP: [snap.docTabs?.HWP],
      SLIDE: [snap.slides],
      BASE: [snap.baseState],
      BOARD: [snap.boardState?.nodes, snap.boardState?.connectors],
      PDF: [fingerprintPdfStudio(snap.pdfStudio), snap.pdfRotationDeg],
    }[mod] || [];
    return hashFingerprint(JSON.stringify(canonicalizeContent(parts, "")));
  }

  function isSafeNodeSpecList(specs, depth) {
    if (specs === undefined || specs === null) return true;
    if (!Array.isArray(specs) || depth > MAX_NODE_SPEC_DEPTH) return false;
    return specs.every((spec) => {
      if (!spec || typeof spec !== "object") return false;
      if (spec.t === "text") return true;
      if (spec.t !== "el" || !/^[a-z][a-z0-9-]*$/i.test(String(spec.tag || ""))) return false;
      if (BLOCKED_SPEC_TAGS.has(String(spec.tag).toLowerCase())) return false;
      const attrs = spec.attrs && typeof spec.attrs === "object" ? spec.attrs : {};
      for (const [name, val] of Object.entries(attrs)) {
        const lower = name.toLowerCase();
        if (lower.startsWith("on")) return false;
        if (URL_ATTRS.has(lower) && !isSafeRestoredUrl(String(val))) return false;
      }
      return isSafeNodeSpecList(spec.children, depth + 1);
    });
  }

  function isRestorableSnapshot(snap) {
    if (!snap || typeof snap !== "object") return false;
    if (!snap.docTabs || typeof snap.docTabs !== "object") return false;
    if (!snap.sheets || typeof snap.sheets !== "object" || !Array.isArray(snap.slides)) return false;
    if (snap.activeModule && !ALL_MODULES.includes(snap.activeModule)) return false;
    for (const key of DOC_MODULES) {
      const tab = snap.docTabs[key];
      if (tab && !isSafeNodeSpecList(tab.editorNodes, 0)) return false;
    }
    return snap.slides.every((s) => s && typeof s === "object" && isSafeNodeSpecList(s.insertedNodes, 0));
  }

  function latinKeyOf(e) {
    if (!e || e.isComposing) return "";
    const key = String(e.key || "");
    const code = String(e.code || "");
    const mod = Boolean(e.ctrlKey || e.metaKey || e.altKey);
    if (
      mod &&
      !(e.getModifierState?.("AltGraph") && !e.metaKey) &&
      /^Key[A-Z]$/.test(code) &&
      (e.altKey || key === "Process" || key === "Unidentified" || (key.length === 1 && key.charCodeAt(0) > 0x7f))
    ) {
      return code.slice(3);
    }
    return key.length === 1 ? key.toUpperCase() : "";
  }

  function shortcutComboFromEvent(e) {
    if (!e || e.isComposing) return "";
    const rawKey = String(e.key || "");
    const mod = Boolean(e.metaKey || e.ctrlKey || e.altKey);
    let key;
    if (mod) {
      key = latinKeyOf(e);
      if (!key && rawKey !== "Process" && rawKey !== "Unidentified") key = rawKey;
    } else {
      if (rawKey === "Process" || rawKey === "Unidentified") return "";
      key = rawKey.length === 1 ? rawKey.toUpperCase() : rawKey;
    }
    if (!key) return "";
    const parts = [];
    if (e.metaKey || e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    parts.push(key);
    return parts.join("+");
  }

  // Local save time in the reference status bar's wording: `2026.12.16. 오후 11:14에 마지막으로 저장되었습니다.`
  function formatSavedAt(ms) {
    const date = new Date(Number(ms) || 0);
    const hours = date.getHours();
    const hour12 = hours % 12 || 12;
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${date.getFullYear()}.${date.getMonth() + 1}.${date.getDate()}. ${hours < 12 ? "오전" : "오후"} ${hour12}:${minutes}`;
  }

  function guessClientPlatform() {
    const nav = host.navigator || {};
    const raw = String(nav.userAgentData?.platform || nav.platform || "");
    if (/mac|iphone|ipad/i.test(raw)) return { platform: "macOS", shortcutModifier: "⌘" };
    if (/win/i.test(raw)) return { platform: "Windows", shortcutModifier: "Ctrl" };
    if (/linux|x11|cros/i.test(raw)) return { platform: "Linux", shortcutModifier: "Ctrl" };
    return { platform: "Desktop", shortcutModifier: "Ctrl" };
  }

  function isMacClient() {
    return guessClientPlatform().shortcutModifier === "⌘";
  }

  function resolveStorage() {
    try { const s = host.localStorage; return typeof s?.getItem === "function" ? s : null; } catch { return null; }
  }

  // True when the workbook holds more than `limit` cells; stops counting at the first one past it.
  function exceedsSheetCells(sheets, limit) {
    let n = 0;
    for (const name of Object.keys(sheets || {})) {
      for (const _ref in sheets[name]) {
        n += 1;
        if (n > limit) return true;
      }
    }
    return false;
  }

  function editableRootFor(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return el?.closest?.('[contenteditable="true"]') || null;
  }

  function captureSelectionRange() {
    const sel = typeof host.getSelection === "function" ? host.getSelection() : null;
    if (!sel?.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!r) return null;
    return typeof r.cloneRange === "function" ? r.cloneRange() : r;
  }

  function isSecretTextField(el) {
    if (!el || String(el.tagName || "").toUpperCase() !== "INPUT") return false;
    return String(el.type || el.getAttribute?.("type") || "").toLowerCase() === "password";
  }

  function execTextFieldEdit(execName, doc = host.document, writeClip) {
    if (!doc || !execName) return false;
    const el = doc.activeElement;
    // Credentials (document passwords, worksheet protection, API keys) are never copied or cut.
    if ((execName === "cut" || execName === "copy") && isSecretTextField(el)) return false;
    try { if (typeof doc.execCommand === "function" && doc.execCommand(execName)) return true; } catch {}
    if (execName !== "cut" && execName !== "copy") return false;
    const isInput = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    const hasRange = isInput && Number.isInteger(el.selectionStart) && Number.isInteger(el.selectionEnd);
    const sel = isInput ? null : (doc.getSelection?.() || doc.defaultView?.getSelection?.() || host.getSelection?.());
    const txt = isInput ? (hasRange ? String(el.value || "").slice(el.selectionStart, el.selectionEnd) : "") : (sel && !sel.isCollapsed ? sel.toString() : "");
    if (!txt || (execName === "cut" && isInput && (el.readOnly || el.disabled))) return false;
    if (typeof writeClip === "function") void writeClip(txt);
    else { try { void host.navigator?.clipboard?.writeText?.(txt)?.catch?.(() => {}); } catch {} }
    if (execName === "copy") return true;
    try { if (typeof doc.execCommand === "function" && doc.execCommand("delete")) return true; } catch {}
    if (!hasRange || typeof el.setRangeText !== "function") return false;
    el.setRangeText("", el.selectionStart, el.selectionEnd, "end");
    const Ev = doc.defaultView?.Event || host.Event;
    el.dispatchEvent?.(typeof Ev === "function" ? new Ev("input", { bubbles: true }) : { type: "input", bubbles: true });
    return true;
  }

  function createWorkspaceSession(deps) {
    const {
      document,
      shortcutBindings,
      getActiveModule,
      getHwpHost,
      captureWorkspaceSnapshot,
      restoreWorkspaceSnapshot,
      runExclusive,
      getWorkspacePanels,
      getDocPaste,
      getSheetController,
    } = deps;
    const isDesktopShell = typeof deps.isDesktopShell === "function" ? deps.isDesktopShell : () => false;

    // Each window keeps its own recovery record (keyed by the window id); a host without window
    // ids (single-page tests) keeps the shared key.
    const storageKey = () => {
      const id = typeof deps.getDocumentId === "function" ? deps.getDocumentId() : "";
      return id ? AUTOSAVE_STORAGE_KEY + "." + id : AUTOSAVE_STORAGE_KEY;
    };
    const docIdOf = () => (typeof deps.getDocumentId === "function" ? String(deps.getDocumentId() || "") : "");
    const desktopRecovery = () => (isDesktopShell() ? (deps.desktopBridge?.recovery || host.__CONSORSOFFICE_DESKTOP_BRIDGE__?.recovery || null) : null);
    const recoveryMod = () => host.__CONSORSOFFICE_WORKSPACE_RECOVERY__ || null;
    let discarded = false;
    let lastReportedDirty = null;
    let lastSavedAt = 0;
    let baselineHash = null;
    let dirty = false;
    let externalDirty = false; // unsaved changes owned by another editor (the embedded HWP editor)
    let pendingActivity = false;
    // An edit since the last comparison with the saved content: the autosave decides after a pause, but what
    // the shell is told ("unsaved") must not wait for it, or a close, quit, logoff or update restart in that
    // time loses the edit without a question. A click alone is no edit.
    let pendingEdit = false;
    let guardRegistered = false;
    let restoring = false;
    const MIN_AUTORECOVER_MIN = 1;
    const MAX_AUTORECOVER_MIN = 120;
    const DEFAULT_AUTORECOVER_MIN = 10;
    let autosaveTimer = null;
    let autoRecoverTimer = null;
    let lastEditableRange = null;
    let bootstrapRetry = null;

    function setFeedback(text) {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    const hasUnsavedChanges = () => dirty || externalDirty || pendingEdit;

    function handleBeforeUnload(ev) {
      void flushAutosaveNow();
      if (!hasUnsavedChanges()) return undefined;
      ev.preventDefault?.();
      ev.returnValue = "";
      return "";
    }

    function saveStateLabel(state) {
      return state === "unsaved" ? "저장 안 됨" : state === "saving" ? "저장 중" : "저장됨";
    }

    function syncUnloadGuard() {
      const shell = document.getElementById("app");
      const unsaved = hasUnsavedChanges();
      const want = unsaved;
      if (shell) shell.dataset.dirty = unsaved ? "true" : "false";
      const saveState = dirty || externalDirty ? "unsaved" : pendingActivity || pendingEdit ? "saving" : "saved";
      const label = saveStateLabel(saveState);
      const saveEl = document.getElementById("status-save-state");
      if (saveEl) {
        saveEl.textContent = label;
        saveEl.dataset.saveState = saveState;
      }
      const titleEl = document.getElementById("eo-titlebar-save-state");
      if (titleEl) {
        titleEl.textContent = "- " + label;
        titleEl.dataset.saveState = saveState;
      }
      const timeEl = document.getElementById("status-save-time");
      if (timeEl) {
        const showTime = saveState === "saved" && lastSavedAt > 0;
        timeEl.hidden = !showTime;
        timeEl.textContent = showTime ? `${formatSavedAt(lastSavedAt)}에 마지막으로 저장되었습니다.` : "";
        if (showTime) timeEl.dataset.savedAt = String(lastSavedAt);
        else delete timeEl.dataset.savedAt;
      }
      if (shell) shell.dataset.saveState = saveState;
      if (lastReportedDirty !== unsaved) {
        lastReportedDirty = unsaved;
        if (typeof deps.onDirtyChange === "function") deps.onDirtyChange(unsaved);
      }
      if (want === guardRegistered) return;
      guardRegistered = want;
      (want ? host.addEventListener : host.removeEventListener)?.("beforeunload", handleBeforeUnload);
    }

    const workbookProtectOf = () => host.__CONSORSOFFICE_SHEET_PROTECT__?.getWorkbook() ?? null;

    function clearExistingRecovery() {
      const docId = docIdOf();
      const desktopRec = desktopRecovery();
      const recHelper = recoveryMod();
      const storage = resolveStorage();
      if (storage) {
        try {
          if (docId && recHelper) recHelper.removeBrowserRecord(storage, docId);
          else storage.removeItem(storageKey());
        } catch {}
      }
      if (desktopRec && docId) return desktopRec.remove(docId).then(() => true, () => false);
      return Promise.resolve(true);
    }

    // The one serialized recovery record both autosave and 새 창 read back.
    function serializedRecoveryRecord(snap, savedAt, dirtyFlag) {
      const record = {
        version: AUTOSAVE_SCHEMA_VERSION,
        savedAt,
        dirty: dirtyFlag,
        baseline: baselineHash,
        titles: typeof deps.getTitles === "function" ? deps.getTitles() : undefined,
        snapshot: snap,
        // The workbook's protection is no part of a snapshot (an undo cannot lift it): the record keeps it beside.
        workbookProtect: workbookProtectOf(),
      };
      return {
        savedAt,
        serialized: JSON.stringify(record),
        modName: typeof deps.getRecoveryModule === "function" ? deps.getRecoveryModule() : getActiveModule(),
        title: typeof deps.getDocumentTitle === "function" ? deps.getDocumentTitle() : "제목 없음",
      };
    }

    function persistRecord(snap, options = {}) {
      if (discarded) return Promise.resolve(false);
      if (autoRecoverDisabled()) return clearExistingRecovery();
      const docId = docIdOf();
      const desktopRec = desktopRecovery();
      const recHelper = recoveryMod();
      if (!dirty) return clearExistingRecovery();
      const { savedAt, serialized, modName, title } = serializedRecoveryRecord(snap, Date.now(), dirty);
      const saveBrowserFallback = () => {
        const storage = resolveStorage();
        if (!storage) return false;
        try {
          if (docId && recHelper) {
            return recHelper.pruneAndStoreBrowserRecord(storage, { id: docId, module: modName, title, savedAt }, serialized, savedAt, options.replaceId || "");
          }
          storage.setItem(storageKey(), serialized);
          return true;
        } catch {
          setFeedback("자동 저장 실패: 브라우저 저장 공간이 부족하거나 차단되었습니다");
          return false;
        }
      };
      if (desktopRec && docId) {
        const req = { id: docId, module: modName, title, savedAt, payloadJson: serialized };
        if (options.replaceId && options.replaceId !== docId) req.replaceId = options.replaceId;
        return desktopRec.save(req).then(
          () => true,
          (err) => {
            if (/등록되지 않은 데스크톱 셸 명령/.test(String(err?.message || err))) return saveBrowserFallback();
            setFeedback("자동 저장 실패: 자동 복구 파일을 저장하지 못했습니다");
            return false;
          }
        );
      }
      return Promise.resolve(saveBrowserFallback());
    }

    function isSheetEditPending() {
      const ae = document.activeElement;
      if (!ae || typeof ae.closest !== "function" || !ae.closest("#pane-sheet")) return false;
      return ae.id === "formula-input" || Boolean(ae.dataset?.editMode);
    }

    // A workbook past the limit is not captured at all: copying it only to count it stalls every autosave tick.
    function skipAutosaveForLargeWorkbook(sheets) {
      if (!exceedsSheetCells(sheets, AUTOSAVE_MAX_SHEET_CELLS)) return false;
      pendingActivity = false;
      pendingEdit = false;
      dirty = true;
      void clearExistingRecovery();
      const saveKey = isMacClient() ? "⌘S" : "Ctrl+S";
      setFeedback(`큰 시트(셀 2만 개 초과)는 자동 저장하지 않습니다. 저장(${saveKey})으로 보관하세요`);
      syncUnloadGuard();
      return true;
    }

    function captureAndPersist(options = {}) {
      // 코파일럿 포인터가 글을 치는 동안은 임시로 쓴 글을 읽지 않는다: 끝난 뒤 다시 잰다.
      if (deps.isCapturePaused?.()) {
        scheduleAutosave();
        return Promise.resolve(false);
      }
      if (deps.getSheetStore && skipAutosaveForLargeWorkbook(deps.getSheetStore())) return Promise.resolve(false);
      const baseCells = host.__CONSORSOFFICE_BASE_STUDIO__?.cellCount?.() || 0;
      if (baseCells > AUTOSAVE_MAX_SHEET_CELLS) {
        pendingActivity = false;
        pendingEdit = false;
        dirty = true;
        void clearExistingRecovery();
        syncUnloadGuard();
        return Promise.resolve(false);
      }
      const snap = captureWorkspaceSnapshot(false);
      if (skipAutosaveForLargeWorkbook(snap.sheets)) return Promise.resolve(false);
      const hash = contentFingerprint(snap, workbookProtectOf());
      if (baselineHash === null) baselineHash = hash;
      pendingActivity = false;
      pendingEdit = false;
      dirty = hash !== baselineHash;
      const saved = persistRecord(snap, options);
      syncUnloadGuard();
      return saved;
    }

    // A second window on the same document ("새 창"): the current content is stored under the new
    // window id before that window opens, and the new window restores it through its `recover` id.
    // The source window's own record stays untouched; the copy keeps the source's saved baseline, so
    // it shows unsaved only when the source did. Edits in the two windows do not sync.
    async function duplicateRecord(targetId) {
      if (discarded) return false;
      const id = String(targetId || "");
      if (!id) return false;
      const desktopRec = desktopRecovery();
      const recHelper = recoveryMod();
      const activeMod = getActiveModule();
      if (activeMod === "HWP" && typeof deps.captureHwpHandoffRecord === "function") {
        const hwpPayload = await Promise.resolve(deps.captureHwpHandoffRecord()).catch(() => null);
        if (!hwpPayload || !hwpPayload.hwpState) return false;
        const savedAt = Date.now();
        const title = hwpPayload.title || (typeof deps.getDocumentTitle === "function" ? deps.getDocumentTitle() : "제목 없음");
        const serialized = JSON.stringify({
          version: AUTOSAVE_SCHEMA_VERSION,
          module: "HWP",
          savedAt,
          dirty: Boolean(hwpPayload.dirty),
          titles: typeof deps.getTitles === "function" ? deps.getTitles() : undefined,
          hwpState: hwpPayload.hwpState,
        });
        if (desktopRec) {
          return desktopRec.save({ id, module: "HWP", title, savedAt, payloadJson: serialized }).then(() => true, () => false);
        }
        const storage = resolveStorage();
        if (!storage) return false;
        try {
          if (recHelper) return recHelper.pruneAndStoreBrowserRecord(storage, { id, module: "HWP", title, savedAt }, serialized, savedAt, "");
          storage.setItem(AUTOSAVE_STORAGE_KEY + "." + id, serialized);
          return true;
        } catch {
          return false;
        }
      }
      const snap = captureWorkspaceSnapshot(false);
      const { savedAt, serialized, modName, title } = serializedRecoveryRecord(snap, Date.now(), hasUnsavedChanges());
      if (desktopRec) {
        return desktopRec.save({ id, module: modName, title, savedAt, payloadJson: serialized }).then(() => true, () => false);
      }
      const storage = resolveStorage();
      if (!storage) return false;
      try {
        if (recHelper) return recHelper.pruneAndStoreBrowserRecord(storage, { id, module: modName, title, savedAt }, serialized, savedAt, "");
        storage.setItem(AUTOSAVE_STORAGE_KEY + "." + id, serialized);
        return true;
      } catch {
        return false;
      }
    }

    function flushAutosaveNow(options = {}) {
      if (autosaveTimer !== null) host.clearTimeout?.(autosaveTimer);
      autosaveTimer = null;
      if (!pendingActivity && !dirty) return Promise.resolve(false);
      if (deps.isCapturePaused?.()) return Promise.resolve(false);
      try {
        return Promise.resolve(captureAndPersist(options));
      } catch {
        dirty = true;
        return Promise.resolve(false);
      }
    }

    // Brings what the window knows of its changes up to date: a sheet cell still being edited is committed,
    // then the content is compared with the saved one. A close decides on the answer of `isDirty` after this.
    async function settle() {
      await deps.whenCaptureAllowed?.();
      await getSheetController?.()?.commitPendingFocusedSheetCell?.(true);
      await runExclusive(() => flushAutosaveNow());
    }

    function autoRecoverIntervalMs() {
      const mod = getActiveModule();
      const officeOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
      const raw = Number(
        mod === "SHEET"
          ? officeOpts?.sheetAutoRecoverMinutes?.()
          : mod === "SLIDE"
            ? officeOpts?.slideAutoRecoverMinutes?.()
            : host.__CONSORSOFFICE_DOC_OPTIONS__?.autoRecoverMinutes?.()
      );
      const mins = Number.isInteger(raw) && raw >= MIN_AUTORECOVER_MIN && raw <= MAX_AUTORECOVER_MIN ? raw : DEFAULT_AUTORECOVER_MIN;
      return mins * 60_000;
    }

    // 저장 ▸ 자동 복구 정보 저장 간격(A): off disables recovery snapshots for DOC windows (PD-1151).
    function autoRecoverDisabled() {
      return getActiveModule() === "DOC" && host.__CONSORSOFFICE_DOC_OPTIONS__?.autoRecoverEnabled?.() === false;
    }

    function clearAutoRecoverTimer() {
      if (autoRecoverTimer !== null) host.clearTimeout?.(autoRecoverTimer);
      autoRecoverTimer = null;
    }

    // The periodic recovery timer runs beside the debounce: edits never push its deadline out, so
    // continuous typing still saves at the configured interval. A settings change restarts it.
    function scheduleAutoRecover({ restart = false } = {}) {
      if (restart) clearAutoRecoverTimer();
      else if (autoRecoverTimer !== null) return;
      if (discarded || deps.isCapturePaused?.()) return;
      if (autoRecoverDisabled()) return;
      autoRecoverTimer = host.setTimeout?.(() => {
        autoRecoverTimer = null;
        const done = () => {
          if (!discarded && dirty) scheduleAutoRecover();
        };
        if (!discarded && (pendingActivity || dirty) && !isSheetEditPending() && !deps.isCapturePaused?.()) {
          void runExclusive(captureAndPersist).catch(() => {}).finally(done);
          return;
        }
        done();
      }, autoRecoverIntervalMs()) ?? null;
    }

    function scheduleAutosave() {
      if (autosaveTimer !== null) host.clearTimeout?.(autosaveTimer);
      autosaveTimer = host.setTimeout?.(() => {
        autosaveTimer = null;
        // A focused sheet cell may hold an uncommitted edit; capture it on the next activity
        // (or the unload flush) instead of racing the cell commit state machine.
        if (isSheetEditPending()) return;
        void runExclusive(captureAndPersist).catch(() => {});
      }, AUTOSAVE_DEBOUNCE_MS) ?? null;
    }

    function noteActivity(isEdit = true) {
      if (restoring) return;
      pendingActivity = true;
      if (isEdit) pendingEdit = true;
      syncUnloadGuard();
      scheduleAutosave();
      scheduleAutoRecover();
    }

    function establishBaseline(restoredRecord) {
      const snap = captureWorkspaceSnapshot(false);
      const hash = contentFingerprint(snap, workbookProtectOf());
      const hasBaseline = typeof restoredRecord?.baseline === "string";
      // A record saved as unsaved without a stored baseline must stay unsaved until it is saved:
      // a sentinel that no content hash can equal keeps later comparisons from calling it clean.
      baselineHash = hasBaseline ? restoredRecord.baseline : restoredRecord?.dirty === true ? "restored-unsaved" : hash;
      dirty = hash !== baselineHash;
      // The content was just compared: what happened before is part of the comparison.
      pendingEdit = false;
      lastSavedAt = Date.now();
      syncUnloadGuard();
    }

    function setExternalDirty(next) {
      externalDirty = Boolean(next);
      syncUnloadGuard();
    }

    function markSaved() {
      return runExclusive(() => {
        const snap = captureWorkspaceSnapshot(false);
        baselineHash = contentFingerprint(snap, workbookProtectOf());
        dirty = false;
        pendingActivity = false;
        pendingEdit = false;
        lastSavedAt = Date.now();
        const cleaned = persistRecord(snap);
        syncUnloadGuard();
        clearAutoRecoverTimer();
        return cleaned;
      });
    }

    function applyRemoteDirtyState({ dirty: nextDirty, baseline } = {}) {
      if (typeof baseline === "string" && baseline) baselineHash = baseline;
      dirty = Boolean(nextDirty);
      pendingActivity = false;
      pendingEdit = false;
      syncUnloadGuard();
    }

    function applyRemoteSavedState({ baseline, savedAt } = {}) {
      if (typeof baseline === "string" && baseline) baselineHash = baseline;
      else baselineHash = contentFingerprint(captureWorkspaceSnapshot(false), workbookProtectOf());
      dirty = false;
      pendingActivity = false;
      pendingEdit = false;
      lastSavedAt = Number(savedAt) || Date.now();
      void clearExistingRecovery();
      syncUnloadGuard();
      clearAutoRecoverTimer();
    }

    // Drops a damaged or expired recovery record so it cannot stay as an orphan or fail on every start.
    function forgetRecoveryRecord(targetId, source) {
      if (source === "desktop" && targetId) {
        const rec = desktopRecovery();
        if (rec?.remove) return rec.remove(targetId).then(() => true, () => false);
        return Promise.resolve(false);
      }
      if (source === "browser") {
        const storage = resolveStorage();
        const recHelper = recoveryMod();
        try {
          if (storage && recHelper && targetId) recHelper.removeBrowserRecord(storage, targetId);
          else if (storage) storage.removeItem(storageKey());
        } catch {}
      }
      return Promise.resolve(true);
    }

    async function restoreFromStorage(recoverIdOverride) {
      const docId = docIdOf();
      const targetId = String(recoverIdOverride || docId || "");
      const desktopRec = desktopRecovery();
      let record = null;
      let source = "";
      if (desktopRec && targetId) {
        let unsupported = false;
        const loaded = await desktopRec.load(targetId).catch((err) => {
          if (/등록되지 않은 데스크톱 셸 명령/.test(String(err?.message || err))) unsupported = true;
          return null;
        });
        if (!unsupported) {
          if (!loaded || typeof loaded.payloadJson !== "string") return null;
          try {
            record = JSON.parse(loaded.payloadJson);
            source = "desktop";
          } catch {
            setFeedback("자동 저장 데이터를 읽을 수 없어 기본 문서로 시작합니다");
            await forgetRecoveryRecord(targetId, "desktop");
            return null;
          }
        }
      }
      if (!record) {
        const storage = resolveStorage();
        if (!storage) return null;
        const readKey = recoverIdOverride && targetId ? AUTOSAVE_STORAGE_KEY + "." + targetId : storageKey();
        try {
          const raw = storage.getItem(readKey);
          if (!raw) return null;
          record = JSON.parse(raw);
          source = "browser";
        } catch {
          setFeedback("자동 저장 데이터를 읽을 수 없어 기본 문서로 시작합니다");
          await forgetRecoveryRecord(targetId, "browser");
          return null;
        }
      }
      const savedAt = Number(record?.savedAt);
      const expired = Number.isFinite(savedAt) && savedAt > 0 && Date.now() - savedAt > RECOVERY_MAX_AGE_MS;
      const hwpStateSafe = host.__CONSORSOFFICE_DOC_SHARED_BUFFER_UTILS__?.isSafeHwpState;
      const isHwpHandoff = record?.version === AUTOSAVE_SCHEMA_VERSION
        && record?.module === "HWP"
        && typeof hwpStateSafe === "function"
        && hwpStateSafe(record?.hwpState)
        && Number.isFinite(savedAt) && savedAt > 0 && !expired;
      if (isHwpHandoff) {
        if (record.titles && typeof deps.applyTitles === "function") deps.applyTitles(record.titles);
        return record;
      }
      if (record?.version !== AUTOSAVE_SCHEMA_VERSION || !isRestorableSnapshot(record.snapshot) || !Number.isFinite(savedAt) || savedAt <= 0 || expired) {
        setFeedback(expired ? "자동 저장 데이터가 만료되어 복원하지 않았습니다" : "자동 저장 데이터 형식이 올바르지 않아 복원하지 않았습니다");
        await forgetRecoveryRecord(targetId, source);
        return null;
      }
      restoring = true;
      try {
        await runExclusive(() => restoreWorkspaceSnapshot(record.snapshot, null));
        host.__CONSORSOFFICE_SHEET_PROTECT__.forgetUnlocked?.();
        host.__CONSORSOFFICE_SHEET_PROTECT__.setWorkbook(record.workbookProtect ?? null);
        if (record.titles && typeof deps.applyTitles === "function") deps.applyTitles(record.titles);
      } finally {
        restoring = false;
      }
      setFeedback("이전 세션의 편집 내용을 자동 저장본에서 복원했습니다");
      return record;
    }

    // Closing a window drops its recovery record and stops writing a new one.
    function discardStoredState() {
      discarded = true;
      if (autosaveTimer !== null) host.clearTimeout?.(autosaveTimer);
      autosaveTimer = null;
      clearAutoRecoverTimer();
      return clearExistingRecovery();
    }

    function installActivityTracking() {
      const root = document.documentElement;
      const nonDoc = "#eo-copilot-shell, #copilot-model-dialog, #btn-copilot-toggle, #export-dialog, #cmd-palette-modal, #find-dialog, #file-open-input, #conv-source-file";
      const isNonDocInputTarget = (t) => Boolean(t?.closest?.(nonDoc));
      for (const type of ["input", "change", "eo-doc-mutated"]) root?.addEventListener?.(type, (ev) => { if (!isNonDocInputTarget(ev?.target)) noteActivity(true); });
      root?.addEventListener?.("click", (ev) => {
        const target = ev?.target;
        if (!isNonDocInputTarget(target) && target?.closest?.(CLICK_MUTATING_CONTROL_SELECTOR)) noteActivity(false);
      });
      host.addEventListener?.("pagehide", () => flushAutosaveNow());
      document.addEventListener?.("eo-doc-options-change", () => {
        if (dirty || pendingActivity) scheduleAutoRecover({ restart: true });
      });
      document.addEventListener?.("selectionchange", () => {
        const r = captureSelectionRange();
        if (r && editableRootFor(r.commonAncestorContainer)) lastEditableRange = r;
      });
    }

    // Hides toolbar groups whose buttons are all hidden, and separators that would dangle.
    function syncToolbarGroupVisibility() {
      const bar = document.getElementById("icon-toolbar");
      if (!bar) return;
      // The header/footer edit group shows by the edit state alone (`doc-page-frame.js`).
      const isRibbon = document.getElementById("app")?.dataset?.eoRibbonChrome === "true";
      const track = bar.querySelector(".tb-scroll-track") || bar;
      const kids = Array.from(track.children).filter((el) => el.dataset?.hfGroup === undefined);
      const hasClass = (el, name) => String(el.className).split(/\s+/).includes(name);
      const isGroup = (el) => hasClass(el, "tb-group");
      const isVisibleGroup = (el) => isGroup(el) && !el.hidden && (isRibbon || !hasClass(el, "eo-home-group"));
      const isButtonHidden = (btn, group) => {
        if (btn.hidden) return true;
        let p = btn.parentElement;
        while (p && p !== group) {
          if (p.hidden) return true;
          p = p.parentElement;
        }
        return false;
      };
      kids.forEach((el) => {
        if (!isGroup(el)) return;
        const btns = Array.from(el.querySelectorAll("button"));
        el.hidden = btns.length > 0 && btns.every((b) => isButtonHidden(b, el));
      });
      let seenVisible = false;
      kids.forEach((el, i) => {
        if (isGroup(el)) {
          if (isVisibleGroup(el)) seenVisible = true;
          return;
        }
        const showSep = seenVisible && kids.slice(i + 1).some(isVisibleGroup);
        el.hidden = !showSep;
        if (showSep) seenVisible = false;
      });
    }

    // A window whose toolbar has no button but the command search (the PDF window) shows no toolbar row: the search is in the menu bar.
    function syncToolbarRowVisibility() {
      const bar = document.getElementById("icon-toolbar");
      if (!bar) return;
      bar.hidden = false;
      const shown = Array.from(bar.querySelectorAll(".tb-btn")).filter((btn) => !btn.hidden && !btn.closest("[hidden]"));
      bar.hidden = shown.every((btn) => btn.dataset.studioCmd === "palette");
      host.__CONSORSOFFICE_TOOLBAR_SCROLL__?.refreshAll?.(document);
    }

    function syncToolbarButtons(mod, commandModule) {
      const hwp = mod === "HWP";
      const hfLabels = hwp ? { "mod-header": "머리말", "mod-footer": "꼬리말" } : { "mod-header": "머리글", "mod-footer": "바닥글" };
      const clipLabels = hwp
        ? { "clip-cut": ["오려 두기", "오려\n두기"], "clip-copy": ["복사하기", "복사\n하기"], "clip-paste": ["붙이기", "붙이기"] }
        : { "clip-cut": ["잘라내기", "잘라\n내기"], "clip-copy": ["복사", "복사"], "clip-paste": ["붙여넣기", "붙여\n넣기"] };
      for (const btn of document.querySelectorAll("#icon-toolbar button")) {
        const cmd = btn.dataset.studioCmd || TOOLBAR_ID_COMMANDS[btn.id];
        if (!cmd) continue;
        // PDF·BASE·BOARD 창은 전용 도구 막대를 쓰므로 공용 #icon-toolbar 줄을 띄우지 않는다(편집 메뉴·단축키 경로는 유지).
        const on = commandModule !== "PDF" && commandModule !== "BASE" && commandModule !== "BOARD" && studioCommandApplies(cmd, commandModule);
        btn.disabled = !on;
        btn.hidden = !on;
        btn.setAttribute("aria-disabled", on ? "false" : "true");
        const hfLabel = hfLabels[cmd], clipPair = clipLabels[cmd];
        if (hfLabel || clipPair) {
          const text = hfLabel || clipPair[0], old = btn.getAttribute("title") || "";
          const suffix = clipPair ? (old.match(/ \([^)]+\)$/)?.[0] || "") : "";
          btn.setAttribute("title", text + suffix);
          btn.setAttribute("aria-label", text);
          const lbl = btn.querySelector(".tb-label");
          if (lbl) lbl.textContent = hfLabel || clipPair[1];
        }
      }
      for (const [id, hwpTxt, offTxt] of [
        ["btn-stylebar-bold", "진하게", "굵게"],
        ["btn-stylebar-italic", "기울임", "기울임꼴"],
        ["btn-stylebar-underline", "밑줄", "밑줄"],
      ]) {
        const btn = document.getElementById(id);
        if (!btn) continue;
        const base = hwp ? hwpTxt : offTxt;
        const suffix = (btn.getAttribute("title") || "").match(/ \([^)]+\)$/)?.[0] || "";
        btn.setAttribute("title", base + suffix);
        btn.setAttribute("aria-label", base);
      }
    }

    function applyModuleContext(mod) {
      const embed = mod === "HWP" && Boolean(getHwpHost?.()?.isEmbedActive());
      // Only the editor's own toolbar is shown while it owns the HWP module (no duplicate chrome).
      const appShell = document.getElementById("app");
      const start = appShell?.dataset.windowKind === "start";
      const isDoc = DOC_MODULES.includes(mod) && !embed && !start;
      if (appShell) appShell.dataset.hwpEmbed = embed ? "true" : "false";
      const styleBar = document.getElementById("doc-style-bar");
      if (styleBar) styleBar.hidden = !isDoc;
      const miniBar = document.getElementById("doc-mini-toolbar");
      if (miniBar && (!isDoc || mod !== "DOC")) miniBar.hidden = true;
      const commandModule = start ? "START" : embed ? "HWP_EMBED" : mod;
      syncToolbarButtons(mod, commandModule);
      syncToolbarGroupVisibility();
      host.__CONSORSOFFICE_MENU_KINDS__.applyMenuKind(document, commandModule);
      host.__CONSORSOFFICE_PAGES_UI__?.sync?.(mod);
      host.__CONSORSOFFICE_PRINT_PREVIEW__?.syncModuleTerms?.();
      for (const item of document.querySelectorAll("[data-hwp-save-as]")) item.hidden = !embed;
      for (const item of document.querySelectorAll("[data-save-as-generic]")) item.hidden = embed;
      syncToolbarRowVisibility();
      host.__CONSORSOFFICE_RIBBON_CHROME__?.apply?.(commandModule);
      for (const item of document.querySelectorAll(".md-item[data-studio-menu-cmd]")) {
        const on = studioCommandApplies(item.dataset.studioMenuCmd, commandModule);
        item.setAttribute("aria-disabled", on ? "false" : "true");
      }
      const exportDisabled = commandModule === "START" || commandModule === "CONV";
      for (const item of document.querySelectorAll(".md-sub, .md-item[data-export-format], .md-item[data-export-dialog]")) {
        if (item.classList.contains("md-sub") && !item.querySelector("[data-export-format]")) continue;
        item.setAttribute("aria-disabled", exportDisabled ? "true" : "false");
      }
      deps.onMenuItemsApplied?.();
      if (typeof deps.onMenuContext === "function") deps.onMenuContext(commandModule);
      for (const id of ["status-sheet-agg", "status-sheet-mode"]) {
        const el = document.getElementById(id);
        if (el) { el.hidden = mod !== "SHEET"; if (mod !== "SHEET") el.textContent = ""; }
      }
      const docStatus = document.querySelector(".statusbar-left-group");
      if (docStatus) docStatus.hidden = !isDoc;
    }

    const {
      writeSystemClipboard, insertTextAtSelection, runClipboardCommand,
      handleShortcutKeydown, runForwardedShortcut, forwardedKeys, applyPlatformChrome,
    } = host.__CONSORSOFFICE_CREATE_WORKSPACE_SESSION_EDIT__({
      document, shortcutBindings, getActiveModule, isDesktopShell, getWorkspacePanels,
      getDocPaste, getSheetController, getLastEditableRange: () => lastEditableRange,
      setFeedback, noteActivity, editableRootFor, captureSelectionRange,
      studioCommandApplies, shortcutComboFromEvent, isMacClient, execTextFieldEdit,
    });

    function showBootstrapError(message, onRetry) {
      bootstrapRetry = onRetry;
      const banner = document.getElementById("bootstrap-error");
      const text = document.getElementById("bootstrap-error-text");
      if (text) text.textContent = "작업 공간을 불러오지 못했습니다: " + message;
      if (banner) banner.hidden = false;
    }

    function hideBootstrapError() {
      bootstrapRetry = null;
      const banner = document.getElementById("bootstrap-error");
      if (banner) banner.hidden = true;
    }

    document.getElementById("btn-bootstrap-retry")?.addEventListener("click", () => {
      if (typeof bootstrapRetry === "function") bootstrapRetry();
    });

    host.__CONSORSOFFICE_WORKSPACE_SESSION_STATE__ = Object.freeze({
      autoRecoverIntervalMs,
    });

    return {
      noteActivity, flushAutosaveNow, duplicateRecord, establishBaseline, markSaved, setExternalDirty, restoreFromStorage,
      getBaselineHash: () => baselineHash, applyRemoteDirtyState, applyRemoteSavedState,
      installActivityTracking, applyModuleContext, runClipboardCommand, insertTextAtSelection,
      handleShortcutKeydown, runForwardedShortcut, isMacClient, forwardedKeys, discardStoredState,
      applyPlatformChrome, showBootstrapError, hideBootstrapError, isDirty: hasUnsavedChanges, settle,
      execTextFieldEdit: (execName) => execTextFieldEdit(execName, document, writeSystemClipboard),
    };
  }

  host.__CONSORSOFFICE_CREATE_WORKSPACE_SESSION__ = createWorkspaceSession;
  host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__ = {
    AUTOSAVE_STORAGE_KEY, studioCommandApplies, latinKeyOf, shortcutComboFromEvent,
    guessClientPlatform, isRestorableSnapshot, isSafeNodeSpecList, contentFingerprint, moduleFingerprint, execTextFieldEdit, formatSavedAt,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
