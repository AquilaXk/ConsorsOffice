(function (host) {
  "use strict";

  // Start screen of a window that has no document yet (PD-098, step 2): left extension rail,
  // sidebar navigation, recent documents card with sorting and list/grid views, featured templates
  // card and full template gallery.
  //
  // Adapted from the reference app `apps/studio-host/src/ui/home-screen.ts` (MIT, Copyright (c) 2025-2026
  // Edward Kim; see THIRD_PARTY_NOTICES.md): keeps the recent-document pagination, opaque-id bridge
  // contract and preview pipeline (`loadRecentPreview`, PD-106), expanded into the two-pane start
  // layout with extension rail, local sidebar views, recent sort/view toggles and live templates.

  const RECENT_PER_PAGE = 5;
  const FAVORITES_KEY = "consorsoffice.home.favorites.v1";
  const TRASH_KEY = "consorsoffice.home.trash.v1";
  const DISMISSED_KEY = "consorsoffice.home.dismissed.v1";
  const MAX_STORED_IDS = 128;
  const MAX_AHEAD_IDS = 16;
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const USER_TPL_ID_RE = /^[0-9a-f]{16}$/;
  const KO_COLLATOR = new Intl.Collator("ko");

  const NEW_DOCUMENTS = Object.freeze([
    { kind: "DOC", railIcon: "home-rail-doc", fileIcon: "home-file-doc", shortLabel: "DOCX", title: "문서" },
    { kind: "PAGES", railIcon: "home-rail-pages", fileIcon: "home-file-pages", shortLabel: "Pages", title: "Pages 문서" },
    { kind: "HWP", railIcon: "home-rail-hwp", fileIcon: "home-file-hwp", shortLabel: "HWP", title: "HWP 문서" },
    { kind: "SHEET", railIcon: "home-rail-sheet", fileIcon: "home-file-sheet", shortLabel: "XLSX", title: "스프레드시트" },
    { kind: "SLIDE", railIcon: "home-rail-slide", fileIcon: "home-file-slide", shortLabel: "PPTX", title: "프레젠테이션" },
    { kind: "BASE", railIcon: "home-rail-base", fileIcon: "home-file-base", shortLabel: "BASE", title: "데이터베이스" },
    { kind: "BOARD", railIcon: "home-rail-board", fileIcon: "home-file-board", shortLabel: "BOARD", title: "보드" },
    { kind: "PDF", railIcon: "home-rail-pdf", fileIcon: "home-file-pdf", shortLabel: "PDF", title: "PDF 스튜디오" },
    { kind: "CONV", railIcon: "home-rail-convert", fileIcon: "home-file-convert", shortLabel: "변환", title: "포맷 변환기" },
  ]);
  const KIND_LABELS = Object.freeze({
    DOC: "문서", PAGES: "Pages 문서", HWP: "HWP 문서", SHEET: "스프레드시트",
    SLIDE: "프레젠테이션", BASE: "데이터베이스", BOARD: "보드", PDF: "PDF", CONV: "포맷 변환기",
  });
  const KIND_ICONS = Object.freeze(Object.fromEntries(NEW_DOCUMENTS.map((d) => [d.kind, d.fileIcon])));
  const SORT_FIELDS = Object.freeze([{ key: "kind", label: "형식" }, { key: "name", label: "이름" }, { key: "modifiedAt", label: "수정 날짜" }]);
  const NAV_TITLES = Object.freeze({ home: "최근 문서", recent: "최근 문서", starred: "중요 문서", trash: "휴지통" });
  const PREVIEW_LINES = ["home-preview-line is-wide", "home-preview-line", "home-preview-line is-short", "home-preview-line is-wide"];
  const PREVIEW_CELLS = 6;
  const PREVIEW_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp"]);
  // Largest Base64 text accepted: the shell's 1 MiB limit for a drawn first page (PD-142; a picture
  // inside a file is at most 256 KiB) as Base64, 4 characters per 3 bytes.
  const PREVIEW_MAX_BASE64_CHARS = Math.ceil((1024 * 1024) / 3) * 4;

  // appendChild-based so the page also works in hosts without ParentNode.append.
  function add(parent, ...children) {
    for (const child of children) parent.appendChild(child);
  }
  function clear(parent) {
    while (parent.firstChild) parent.firstChild.remove();
  }

  function decodePreview(view, env) {
    if (!view || !PREVIEW_MIMES.has(view.mime) || typeof view.base64 !== "string") return null;
    if (view.base64.length === 0 || view.base64.length > PREVIEW_MAX_BASE64_CHARS) return null;
    try {
      return host.__CONSORSOFFICE_SHEET_UTILS__.base64ToBytes(view.base64, env.atob);
    } catch {
      return null;
    }
  }

  function parseTimestamp(value) {
    if (value === undefined || value === null || value === "") return 0;
    const ms = typeof value === "number" ? value : Date.parse(String(value));
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  }

  function formatModifiedAt(value) {
    const ms = parseTimestamp(value);
    if (!ms) return "";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    const h24 = d.getHours();
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${h24 < 12 ? "오전" : "오후"} ${h24 % 12 || 12}:${pad(d.getMinutes())}`;
  }

  function sanitizeIdList(raw, excludeId, limit) {
    if (!Array.isArray(raw)) return [];
    const out = new Set();
    for (const item of raw) {
      if (typeof item === "string" && item !== excludeId && ID_PATTERN.test(item)) {
        out.add(item);
        if (out.size >= limit) break;
      }
    }
    return [...out];
  }

  function readIdSet(env, key) {
    try {
      const raw = env?.localStorage?.getItem(key);
      return new Set(raw ? sanitizeIdList(JSON.parse(raw), null, MAX_STORED_IDS) : []);
    } catch { return new Set(); }
  }

  function writeIdSet(env, key, set) {
    try {
      if (!env?.localStorage) return false;
      env.localStorage.setItem(key, JSON.stringify([...set].slice(0, MAX_STORED_IDS)));
      return true;
    } catch { return false; }
  }

  function readDismissedMap(env, key) {
    const out = new Map();
    try {
      const raw = env?.localStorage?.getItem(key);
      if (!raw) return out;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of sanitizeIdList(parsed, null, MAX_STORED_IDS)) out.set(id, { modifiedAt: null, openedAt: null, ahead: [] });
        return out;
      }
      if (!parsed || typeof parsed !== "object") return out;
      for (const id of Object.keys(parsed)) {
        if (!ID_PATTERN.test(id)) continue;
        const val = parsed[id];
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        const modifiedAt = val.modifiedAt === null ? null : parseTimestamp(val.modifiedAt);
        const openedAt = val.openedAt === undefined || val.openedAt === null ? null : parseTimestamp(val.openedAt);
        out.set(id, { modifiedAt, openedAt, ahead: sanitizeIdList(val.ahead, id, MAX_AHEAD_IDS) });
        if (out.size >= MAX_STORED_IDS) break;
      }
    } catch { /* ignore corrupted storage */ }
    return out;
  }

  function writeDismissedMap(env, key, map) {
    try {
      if (!env?.localStorage) return false;
      const obj = Object.create(null);
      let count = 0;
      for (const [id, rec] of map.entries()) {
        if (count >= MAX_STORED_IDS) break;
        obj[id] = { modifiedAt: rec.modifiedAt, openedAt: rec.openedAt, ahead: rec.ahead.slice(0, MAX_AHEAD_IDS) };
        count += 1;
      }
      env.localStorage.setItem(key, JSON.stringify(obj));
      return true;
    } catch { return false; }
  }

  function undismissStoredRecent(env, id) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) return;
    const dismissed = readDismissedMap(env, DISMISSED_KEY);
    if (dismissed.delete(id)) writeDismissedMap(env, DISMISSED_KEY, dismissed);
    const trashed = readIdSet(env, TRASH_KEY);
    if (trashed.delete(id)) writeIdSet(env, TRASH_KEY, trashed);
  }

  function createHomeScreen(deps) {
    const { document, onOpenRecent } = deps;
    const onOpenTemplate = typeof deps.onOpenTemplate === "function" ? deps.onOpenTemplate : () => {};
    const onRecover = typeof deps.onRecover === "function" ? deps.onRecover : () => {};
    const onDiscardRecovery = typeof deps.onDiscardRecovery === "function" ? deps.onDiscardRecovery : () => {};
    const env = deps.env || host;
    const loadPreview = typeof deps.loadPreview === "function" ? deps.loadPreview : null;
    const canDecode = () =>
      typeof env.createImageBitmap === "function" &&
      typeof env.Blob === "function" &&
      typeof env.atob === "function";

    const favoriteIds = readIdSet(env, FAVORITES_KEY);
    const trashedIds = readIdSet(env, TRASH_KEY);
    const dismissedMap = readDismissedMap(env, DISMISSED_KEY);
    let storageWritable = Boolean(env?.localStorage);

    let recents = [], recoveries = [], userTemplates = [], previewBoxes = [];
    let activeNav = "home", viewMode = "list", sortKey = "modifiedAt", sortDir = "desc";
    let page = 0, tplCategory = "all", tplQuery = "", previewRun = 0;

    function element(tag, className, text) {
      const el = document.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    }
    const button = (className, label) => { const el = element("button", className, label); el.type = "button"; return el; };
    const iconSlot = (className, iconName) => { const s = element("span", className); s.dataset.icon = iconName; s.setAttribute("aria-hidden", "true"); return s; };
    const paintIcons = (scope) => host.__CONSORSOFFICE_ICONS__?.applyIcons(document, scope);
    const onClick = (el, fn) => el.addEventListener("click", (ev) => { ev.stopPropagation?.(); fn(ev); });
    const labelBtn = (el, label) => { el.setAttribute("aria-label", label); el.title = label; };
    const setPressed = (el, active) => { el.classList.toggle("is-active", active); el.setAttribute("aria-pressed", active ? "true" : "false"); };
    const saveSet = (key, set) => { if (!writeIdSet(env, key, set)) storageWritable = false; };
    const saveDismissed = () => { if (!writeDismissedMap(env, DISMISSED_KEY, dismissedMap)) storageWritable = false; };
    const persistPurge = () => { saveSet(TRASH_KEY, trashedIds); saveDismissed(); saveSet(FAVORITES_KEY, favoriteIds); render(); };

    function syncStoredState() {
      if (!storageWritable || !env?.localStorage) return;
      try {
        const nextTrash = readIdSet(env, TRASH_KEY);
        const nextDismissed = readDismissedMap(env, DISMISSED_KEY);
        trashedIds.clear(); for (const id of nextTrash) trashedIds.add(id);
        dismissedMap.clear(); for (const [k, v] of nextDismissed) dismissedMap.set(k, v);
      } catch { storageWritable = false; }
    }

    function dismissedSnapshot(id) {
      const idx = recents.findIndex((e) => e && e.id === id);
      const entry = idx >= 0 ? recents[idx] : null;
      const ahead = idx > 0 ? sanitizeIdList(recents.slice(0, idx).map((e) => e?.id), id, MAX_AHEAD_IDS) : [];
      return { modifiedAt: parseTimestamp(entry?.modifiedAt), openedAt: parseTimestamp(entry?.openedAt), ahead };
    }

    function reconcileDismissed(entries) {
      if (dismissedMap.size === 0) return;
      const posById = new Map();
      const entryById = new Map();
      const orderedIds = [];
      for (const entry of entries) {
        if (!entry || typeof entry.id !== "string" || !ID_PATTERN.test(entry.id) || posById.has(entry.id)) continue;
        posById.set(entry.id, orderedIds.length);
        entryById.set(entry.id, entry);
        orderedIds.push(entry.id);
      }
      let changed = false;
      for (const [id, rec] of [...dismissedMap.entries()]) {
        const entry = entryById.get(id);
        if (!entry) { dismissedMap.delete(id); changed = true; continue; }
        const curPos = posById.get(id);
        const curMod = parseTimestamp(entry.modifiedAt);
        const curOpened = parseTimestamp(entry.openedAt);
        const curAhead = orderedIds.slice(0, curPos).slice(0, MAX_AHEAD_IDS);
        if (rec.modifiedAt === null) {
          rec.modifiedAt = curMod; rec.openedAt = curOpened; rec.ahead = curAhead;
          changed = true; continue;
        }
        let hydratedOpened = false;
        if (rec.openedAt === null) { rec.openedAt = curOpened; hydratedOpened = true; changed = true; }
        const promoted = rec.ahead.some((prev) => {
          const prevPos = posById.get(prev);
          return prevPos !== undefined && curPos < prevPos;
        });
        if (curMod > rec.modifiedAt || (!hydratedOpened && curOpened > rec.openedAt) || promoted) {
          dismissedMap.delete(id); changed = true; continue;
        }
        const nextAhead = sanitizeIdList([...curAhead, ...rec.ahead], id, MAX_AHEAD_IDS);
        if (nextAhead.length !== rec.ahead.length || nextAhead.some((x, i) => x !== rec.ahead[i])) {
          rec.ahead = nextAhead; changed = true;
        }
      }
      if (changed) saveDismissed();
    }

    function undismissRecent(id) {
      if (typeof id !== "string" || !ID_PATTERN.test(id)) return;
      let changed = false;
      if (dismissedMap.delete(id)) { saveDismissed(); changed = true; }
      if (trashedIds.delete(id)) { saveSet(TRASH_KEY, trashedIds); changed = true; }
      if (changed) render();
    }

    function railButton(title, shortLabel, icon, extraClass) {
      const el = button(extraClass ? "home-action " + extraClass : "home-action");
      labelBtn(el, title);
      const text = element("span", "home-action-text");
      add(text, element("span", "home-action-title", shortLabel));
      add(el, iconSlot("home-action-icon", icon), text);
      return el;
    }

    // ---- Left rail + sidebar ----------------------------------------------------------------

    const root = element("section", "home-screen");
    root.id = "home-screen";
    root.hidden = true;
    root.setAttribute("aria-label", "시작 화면");

    const shell = element("div", "home-shell");
    const aside = element("aside", "home-aside");
    const brand = element("div", "home-brand");
    const brandIcon = element("span", "home-brand-icon");
    const brandLogo = element("img", "home-brand-logo");
    brandLogo.setAttribute("src", "./favicon.svg");
    brandLogo.setAttribute("alt", "");
    brandLogo.setAttribute("aria-hidden", "true");
    add(brandIcon, brandLogo);
    add(brand, brandIcon, element("span", "home-brand-name", "ConsorsOffice"));

    const asideBody = element("div", "home-aside-body");

    // Left narrow extension rail (reuses `.home-hero > .home-actions > .home-action` structure).
    const hero = element("div", "home-hero");
    const actions = element("div", "home-actions");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", "새 문서");

    const railTplBtn = railButton("템플릿", "템플릿", "home-rail-template", "is-rail-template");
    railTplBtn.dataset.homeNav = "templates";
    railTplBtn.setAttribute("aria-pressed", "false");
    railTplBtn.addEventListener("click", () => setActiveNav(activeNav === "templates" ? "home" : "templates"));
    add(actions, railTplBtn);

    for (const doc of NEW_DOCUMENTS) {
      const el = railButton(doc.title, doc.shortLabel, doc.railIcon);
      el.dataset.windowNew = doc.kind;
      el.dataset.kind = doc.kind;
      add(actions, el);
    }
    add(hero, actions);

    // Sidebar navigation menu.
    const nav = element("nav", "home-nav");
    nav.setAttribute("aria-label", "홈 메뉴");
    const navButtons = new Map();

    function createNavItem(key, label, iconName, isFileOpen) {
      const btn = button("home-nav-item");
      add(btn, iconSlot("home-nav-icon", iconName), element("span", "home-nav-label", label));
      if (isFileOpen) {
        btn.dataset.fileOpen = "true";
      } else {
        btn.dataset.homeNav = key;
        btn.addEventListener("click", () => setActiveNav(key));
        navButtons.set(key, btn);
      }
      return btn;
    }

    const navPrimary = element("div", "home-nav-group");
    add(navPrimary, createNavItem("home", "홈", "home", false), createNavItem("computer", "내 컴퓨터", "monitor", true));
    const navSep = element("div", "home-nav-sep");
    navSep.setAttribute("aria-hidden", "true");
    const navSecondary = element("div", "home-nav-group");
    add(navSecondary, createNavItem("recent", "최근 문서", "history", false), createNavItem("starred", "중요 문서", "star", false), createNavItem("trash", "휴지통", "trash", false));
    add(nav, navPrimary, navSep, navSecondary);
    add(asideBody, hero, nav);
    add(aside, brand, asideBody);

    // ---- Right main content -----------------------------------------------------------------

    const main = element("main", "home-main");

    // Recovery section (shown only when recovery snapshots exist).
    const recoverySection = element("section", "home-recovery home-card");
    recoverySection.hidden = true;
    const recoveryHeader = element("div", "home-card-header");
    const recoveryList = element("div", "home-recovery-list");
    add(recoveryHeader, element("h2", "home-recovery-title", "문서 복구"));
    add(recoverySection, recoveryHeader, recoveryList);

    // Recent documents card.
    const recentSection = element("section", "home-recent home-card");
    const header = element("div", "home-section-header");
    const sectionTitle = element("h2", "home-section-title", "최근 문서");
    const controls = element("div", "home-recent-controls");

    const emptyTrashBtn = button("home-trash-empty-btn", "휴지통 비우기");
    emptyTrashBtn.dataset.homeTrashEmpty = "true";
    emptyTrashBtn.hidden = true;
    emptyTrashBtn.addEventListener("click", () => {
      for (const id of trashedIds) {
        if (recents.some((e) => e && e.id === id)) dismissedMap.set(id, dismissedSnapshot(id));
        favoriteIds.delete(id);
      }
      trashedIds.clear();
      persistPurge();
    });

    const sortGroup = element("div", "home-sort-group");
    sortGroup.setAttribute("role", "group");
    sortGroup.setAttribute("aria-label", "정렬");
    const sortButtons = new Map();
    for (const def of SORT_FIELDS) {
      const btn = button("home-sort-btn");
      btn.dataset.homeSort = def.key;
      const lbl = element("span", "home-sort-label", def.label);
      const dirSlot = iconSlot("home-sort-dir", "chevron-down");
      add(btn, lbl, dirSlot);
      btn.addEventListener("click", () => {
        if (sortKey === def.key) {
          sortDir = sortDir === "desc" ? "asc" : "desc";
        } else {
          sortKey = def.key;
          sortDir = def.key === "modifiedAt" ? "desc" : "asc";
        }
        page = 0;
        render();
      });
      sortButtons.set(def.key, { btn, dirSlot });
      add(sortGroup, btn);
    }

    const viewToggle = element("div", "home-view-toggle");
    viewToggle.setAttribute("role", "group");
    viewToggle.setAttribute("aria-label", "보기 전환");
    const makeViewBtn = (mode, label, icon) => {
      const btn = button("home-view-btn");
      btn.dataset.homeView = mode;
      labelBtn(btn, label);
      add(btn, iconSlot("home-view-icon", icon));
      btn.addEventListener("click", () => setViewMode(mode));
      return btn;
    };
    const listViewBtn = makeViewBtn("list", "목록 보기", "view-list");
    const gridViewBtn = makeViewBtn("grid", "격자 보기", "view-grid");
    add(viewToggle, listViewBtn, gridViewBtn);

    const pagination = element("div", "home-recent-pagination");
    const prevButton = button("home-recent-page-btn home-recent-page-prev", "이전");
    const pageLabel = element("span", "home-recent-page-label");
    const nextButton = button("home-recent-page-btn home-recent-page-next", "다음");
    add(pagination, prevButton, pageLabel, nextButton);

    add(controls, emptyTrashBtn, sortGroup, viewToggle, pagination);
    add(header, sectionTitle, controls);

    const track = element("div", "home-recent-track");
    track.dataset.view = viewMode;
    const recentEmpty = element("div", "home-empty-state");
    recentEmpty.setAttribute("role", "status");
    recentEmpty.hidden = true;
    add(recentSection, header, track, recentEmpty);

    // Templates summary card on Home.
    const templatesSection = element("section", "home-templates home-card");
    const templatesHeader = element("div", "home-card-header");
    add(templatesHeader, element("h2", "home-card-title", "템플릿"));
    const templatesStrip = element("div", "home-templates-strip");
    add(templatesSection, templatesHeader, templatesStrip);

    // Expanded Templates gallery view (opened by `+ 더보기` or left rail `템플릿`).
    const gallerySection = element("section", "home-templates-gallery home-card");
    gallerySection.hidden = true;
    const galleryHeader = element("div", "home-tpl-gallery-header");
    const galleryHeaderLeft = element("div", "home-tpl-gallery-left");
    const backBtn = button("home-tpl-back-btn");
    backBtn.dataset.homeTplBack = "true";
    backBtn.setAttribute("aria-label", "홈으로 돌아가기");
    add(backBtn, iconSlot("home-tpl-back-icon", "chevron-left"), element("span", "", "홈"));
    backBtn.addEventListener("click", () => setActiveNav("home"));
    add(galleryHeaderLeft, backBtn, element("h2", "home-card-title", "템플릿"));

    const searchWrap = element("div", "home-tpl-search-wrap");
    const searchInput = element("input", "home-tpl-search");
    searchInput.type = "search";
    searchInput.placeholder = "템플릿 검색";
    searchInput.setAttribute("aria-label", "템플릿 검색");
    searchInput.addEventListener("input", () => {
      tplQuery = String(searchInput.value || "").trim().toLowerCase();
      renderTemplateGallery();
    });
    add(searchWrap, iconSlot("home-tpl-search-icon", "search"), searchInput);
    add(galleryHeader, galleryHeaderLeft, searchWrap);

    const galleryBar = element("div", "home-tpl-gallery-bar");
    const categoryTabs = element("div", "home-tpl-cats");
    categoryTabs.setAttribute("role", "tablist");
    categoryTabs.setAttribute("aria-label", "템플릿 범주");
    const openTplFileBtn = button("home-tpl-open-btn");
    openTplFileBtn.dataset.homeOpenFile = "true";
    openTplFileBtn.dataset.fileOpen = "true";
    add(openTplFileBtn, iconSlot("home-tpl-open-icon", "folder-open"), element("span", "", "서식 파일 열기"));
    add(galleryBar, categoryTabs, openTplFileBtn);

    const galleryGrid = element("div", "home-tpl-grid");
    const galleryEmpty = element("div", "home-tpl-empty");
    galleryEmpty.setAttribute("role", "status");
    galleryEmpty.hidden = true;
    add(gallerySection, galleryHeader, galleryBar, galleryGrid, galleryEmpty);

    gallerySection.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      if (tplQuery) {
        tplQuery = "";
        searchInput.value = "";
        renderTemplateGallery();
        searchInput.focus?.();
      } else {
        setActiveNav("home");
      }
    });

    add(main, recoverySection, recentSection, templatesSection, gallerySection);
    add(shell, aside, main);
    add(root, shell);

    // ---- Filtering & Sorting ----------------------------------------------------------------

    function filteredRecents() {
      const indexed = recents
        .filter((entry) => entry && typeof entry.id === "string" && entry.id !== "")
        .map((entry, idx) => ({ entry, idx }));
      const base = indexed.filter(({ entry }) => {
        if (dismissedMap.has(entry.id)) return false;
        const isTrashed = trashedIds.has(entry.id);
        if (activeNav === "trash") return isTrashed;
        if (isTrashed) return false;
        if (activeNav === "starred") return favoriteIds.has(entry.id);
        return true;
      });
      const dir = sortDir === "asc" ? 1 : -1;
      base.sort((a, b) => {
        let cmp = 0;
        if (sortKey === "name") {
          cmp = KO_COLLATOR.compare(String(a.entry.name || ""), String(b.entry.name || ""));
        } else if (sortKey === "kind") {
          const ka = KIND_LABELS[a.entry.kind] || String(a.entry.kind || "");
          const kb = KIND_LABELS[b.entry.kind] || String(b.entry.kind || "");
          cmp = KO_COLLATOR.compare(ka, kb) || KO_COLLATOR.compare(String(a.entry.name || ""), String(b.entry.name || ""));
        } else {
          const ta = typeof a.entry.modifiedAt === "number" && Number.isFinite(a.entry.modifiedAt) ? a.entry.modifiedAt : -1;
          const tb = typeof b.entry.modifiedAt === "number" && Number.isFinite(b.entry.modifiedAt) ? b.entry.modifiedAt : -1;
          if (ta !== tb) cmp = ta < tb ? -1 : 1;
          else return sortDir === "desc" ? a.idx - b.idx : b.idx - a.idx;
        }
        if (cmp !== 0) return cmp * dir;
        return a.idx - b.idx;
      });
      return base.map((item) => item.entry);
    }

    const totalPagesFor = (list) => {
      if (activeNav === "recent") return list.length === 0 ? 0 : 1;
      return Math.ceil(list.length / RECENT_PER_PAGE);
    };

    // ---- Previews ---------------------------------------------------------------------------

    function previewSkeleton(kind) {
      const preview = element("div", "home-recent-preview");
      preview.dataset.kind = kind || "DOC";
      add(preview, element("div", "home-preview-bar"));
      for (const cls of PREVIEW_LINES) add(preview, element("div", cls));
      const grid = element("div", "home-preview-grid");
      for (let i = 0; i < PREVIEW_CELLS; i += 1) add(grid, element("div", "home-preview-cell"));
      add(preview, grid);
      return preview;
    }

    async function showPreview(box, view) {
      const bytes = decodePreview(view, env);
      if (!bytes) return;
      const bitmap = await env.createImageBitmap(new env.Blob([bytes], { type: view.mime }));
      const canvas = element("canvas", "home-preview-canvas");
      const context = bitmap.width > 0 && bitmap.height > 0 ? canvas.getContext("2d") : null;
      if (!context) {
        bitmap.close?.();
        return;
      }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      clear(box);
      add(box, canvas);
      box.classList.add("is-loaded");
    }

    async function loadOnePreview(run, id, box) {
      try {
        const view = await loadPreview(id);
        if (run === previewRun) await showPreview(box, view);
      } catch {
        // keep the skeleton
      }
    }

    async function loadPreviews(run, boxes, index = 0) {
      if (run !== previewRun || index >= boxes.length) return;
      await loadOnePreview(run, boxes[index].id, boxes[index].box);
      await loadPreviews(run, boxes, index + 1);
    }

    function startPreviews() {
      previewRun += 1;
      if (!loadPreview || !canDecode() || previewBoxes.length === 0) return;
      const run = previewRun;
      const boxes = previewBoxes;
      env.setTimeout(() => {
        void loadPreviews(run, boxes);
      }, 0);
    }

    // ---- Recent rows & cards ----------------------------------------------------------------

    function toggleFavorite(id) {
      const wasFocused = document.activeElement?.dataset?.recentStar === id;
      if (favoriteIds.has(id)) favoriteIds.delete(id);
      else favoriteIds.add(id);
      saveSet(FAVORITES_KEY, favoriteIds);
      render();
      if (wasFocused) track.querySelector?.(`[data-recent-star="${id}"]`)?.focus?.();
    }

    function moveToTrash(id) {
      trashedIds.add(id);
      saveSet(TRASH_KEY, trashedIds);
      render();
    }

    function restoreFromTrash(id) {
      trashedIds.delete(id);
      saveSet(TRASH_KEY, trashedIds);
      render();
    }

    function purgeFromTrash(id) {
      trashedIds.delete(id);
      favoriteIds.delete(id);
      if (recents.some((e) => e && e.id === id)) dismissedMap.set(id, dismissedSnapshot(id));
      persistPurge();
    }

    function recentRow(entry) {
      const row = element("div", "home-recent-row");
      const card = button("home-recent-card");
      card.dataset.recentId = entry.id;
      card.dataset.kind = entry.kind || "";
      card.title = entry.name;

      const badge = element("span", "home-recent-badge");
      badge.dataset.kind = entry.kind || "";
      add(badge, iconSlot("home-recent-icon", KIND_ICONS[entry.kind] || "home-file-doc"));

      const meta = element("div", "home-recent-meta");
      const nameEl = element("div", "home-recent-name", entry.name);
      const sub = element("div", "home-recent-sub");
      const pathEl = element("div", "home-recent-path", KIND_LABELS[entry.kind] || "");
      const dateText = formatModifiedAt(entry.modifiedAt);
      add(sub, pathEl);
      if (dateText) add(sub, element("div", "home-recent-date", dateText));
      add(meta, nameEl, sub);

      const box = previewSkeleton(entry.kind);
      previewBoxes.push({ id: entry.id, box });
      add(card, badge, meta, box);
      onClick(card, () => onOpenRecent(entry.id));

      const rowActions = element("div", "home-recent-row-actions");
      if (activeNav === "trash") {
        const restoreBtn = button("home-row-action-btn is-text", "복원");
        restoreBtn.dataset.recentRestore = entry.id;
        onClick(restoreBtn, () => restoreFromTrash(entry.id));
        const purgeBtn = button("home-row-action-btn is-text is-danger", "삭제");
        purgeBtn.dataset.recentPurge = entry.id;
        labelBtn(purgeBtn, "영구 삭제");
        onClick(purgeBtn, () => purgeFromTrash(entry.id));
        add(rowActions, restoreBtn, purgeBtn);
      } else {
        const starred = favoriteIds.has(entry.id);
        const starBtn = button("home-row-action-btn" + (starred ? " is-starred" : ""));
        starBtn.dataset.recentStar = entry.id;
        starBtn.setAttribute("aria-pressed", starred ? "true" : "false");
        labelBtn(starBtn, starred ? "중요 문서 해제" : "중요 문서");
        add(starBtn, iconSlot("home-row-action-icon", starred ? "star-filled" : "star"));
        onClick(starBtn, () => toggleFavorite(entry.id));

        const trashBtn = button("home-row-action-btn");
        trashBtn.dataset.recentTrash = entry.id;
        labelBtn(trashBtn, "휴지통으로 이동");
        add(trashBtn, iconSlot("home-row-action-icon", "trash"));
        onClick(trashBtn, () => moveToTrash(entry.id));
        add(rowActions, starBtn, trashBtn);
      }

      add(row, card, rowActions);
      return row;
    }

    function placeholderCard() {
      const card = element("div", "home-recent-card is-placeholder");
      card.setAttribute("aria-hidden", "true");
      add(card, element("div", "home-recent-meta"), element("div", "home-recent-preview"));
      return card;
    }

    function updateControls(list) {
      const pages = totalPagesFor(list);
      pagination.hidden = pages <= 1;
      pageLabel.textContent = pages === 0 ? "" : `${page + 1} / ${pages}`;
      prevButton.disabled = page === 0;
      nextButton.disabled = pages === 0 || page >= pages - 1;
      emptyTrashBtn.hidden = !(activeNav === "trash" && list.length > 0);

      for (const [key, { btn, dirSlot }] of sortButtons.entries()) {
        const active = key === sortKey;
        const labelDef = SORT_FIELDS.find((f) => f.key === key);
        setPressed(btn, active);
        if (labelDef) btn.setAttribute("aria-label", active ? `${labelDef.label} (${sortDir === "asc" ? "오름차순" : "내림차순"})` : labelDef.label);
        dirSlot.hidden = !active;
        const iconName = sortDir === "asc" ? "chevron-up" : "chevron-down";
        if (active && dirSlot.dataset.icon !== iconName) host.__CONSORSOFFICE_ICONS__?.setIcon(document, dirSlot, iconName);
      }
      setPressed(listViewBtn, viewMode === "list");
      setPressed(gridViewBtn, viewMode === "grid");
      track.dataset.view = viewMode;
    }

    // ---- Templates card & gallery -----------------------------------------------------------

    function templateButton(entry, cardClass) {
      const btn = button(cardClass + (entry.wide ? " is-wide" : ""));
      btn.dataset.homeTemplate = entry.id;
      btn.dataset.kind = entry.kind;
      btn.title = entry.name;
      const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
      const thumbWrap = element("div", "home-tpl-thumb" + (entry.wide ? " is-wide" : ""));
      if (tplApi?.renderThumb) add(thumbWrap, tplApi.renderThumb(document, entry));
      const meta = element("div", "home-tpl-meta");
      add(meta, element("span", "home-tpl-name", entry.name));
      if (cardClass === "home-tpl-gallery-card" && entry.tag) {
        add(meta, element("span", "home-tpl-tag", entry.tag));
      }
      add(btn, thumbWrap, meta);
      onClick(btn, () => onOpenTemplate(entry));
      return btn;
    }

    function renderFeaturedTemplates() {
      clear(templatesStrip);
      const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
      const items = tplApi?.featuredTemplates?.() || [];
      for (const item of items) add(templatesStrip, templateButton(item, "home-tpl-item"));
      const more = button("home-tpl-more");
      more.dataset.homeTplMore = "true";
      more.setAttribute("aria-label", "템플릿 더보기");
      const circleWrap = element("span", "home-tpl-more-circle");
      add(circleWrap, iconSlot("home-tpl-more-icon", "home-plus"));
      add(more, circleWrap, element("span", "home-tpl-name", "더보기"));
      more.addEventListener("click", () => setActiveNav("templates"));
      add(templatesStrip, more);
      paintIcons(templatesStrip);
    }

    function allTemplates() {
      const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
      const builtIn = tplApi?.CATALOG ? [...tplApi.CATALOG] : [];
      const userMapped = userTemplates
        .filter((item) => item && typeof item.id === "string" && USER_TPL_ID_RE.test(item.id) && typeof item.name === "string" && item.name.trim() !== "")
        .map((item) => ({
          id: "user:" + item.id,
          userTemplateId: item.id,
          kind: item.format === "template" ? "PAGES" : "DOC",
          name: item.name.trim(),
          category: "USER",
          tag: "나의 템플릿",
          thumb: "user",
          wide: false,
        }));
      return [...userMapped, ...builtIn];
    }

    const categoryTabButtons = [];

    function initTemplateCategories() {
      if (categoryTabButtons.length > 0) return;
      const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
      const cats = tplApi?.CATEGORIES || [];
      for (const cat of cats) {
        const tab = button("home-tpl-cat-btn");
        tab.setAttribute("role", "tab");
        tab.dataset.tplCategory = cat.id;
        tab.textContent = cat.label;
        tab.addEventListener("click", () => {
          tplCategory = cat.id;
          renderTemplateGallery();
        });
        tab.addEventListener("keydown", (ev) => {
          const idx = categoryTabButtons.indexOf(tab);
          if (idx < 0) return;
          let nextIdx = -1;
          if (ev.key === "ArrowRight") nextIdx = (idx + 1) % categoryTabButtons.length;
          else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + categoryTabButtons.length) % categoryTabButtons.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = categoryTabButtons.length - 1;
          if (nextIdx < 0) return;
          ev.preventDefault?.();
          const nextTab = categoryTabButtons[nextIdx];
          tplCategory = nextTab.dataset.tplCategory;
          renderTemplateGallery();
          nextTab.focus?.();
        });
        categoryTabButtons.push(tab);
        add(categoryTabs, tab);
      }
    }

    function syncTemplateCategories() {
      initTemplateCategories();
      for (const tab of categoryTabButtons) {
        const active = tab.dataset.tplCategory === tplCategory;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.tabIndex = active ? 0 : -1;
      }
    }

    function renderTemplateGallery() {
      syncTemplateCategories();
      clear(galleryGrid);
      const list = allTemplates().filter((item) => {
        if (tplCategory !== "all" && item.category !== tplCategory) return false;
        if (!tplQuery) return true;
        const hay = `${item.name} ${item.tag || ""} ${KIND_LABELS[item.kind] || ""}`.toLowerCase();
        return hay.includes(tplQuery);
      });
      gallerySection.classList.toggle("is-empty", list.length === 0);
      galleryEmpty.hidden = list.length > 0;
      if (list.length === 0) galleryEmpty.textContent = tplQuery ? "검색 결과 없음" : tplCategory === "USER" ? "나의 템플릿 없음" : "템플릿 없음";
      for (const item of list) add(galleryGrid, templateButton(item, "home-tpl-gallery-card"));
      paintIcons(gallerySection);
    }

    async function refreshUserTemplates() {
      const store = host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
      if (!store?.list) { userTemplates = []; return; }
      try {
        const items = await store.list();
        userTemplates = Array.isArray(items) ? items : [];
      } catch {
        userTemplates = [];
      }
      if (activeNav === "templates") renderTemplateGallery();
    }

    // ---- Navigation & render ----------------------------------------------------------------

    function syncNavigation() {
      const isTemplates = activeNav === "templates";
      recentSection.hidden = isTemplates;
      templatesSection.hidden = activeNav !== "home";
      gallerySection.hidden = !isTemplates;
      if (NAV_TITLES[activeNav]) sectionTitle.textContent = NAV_TITLES[activeNav];
      setPressed(railTplBtn, isTemplates);
      for (const [key, btn] of navButtons.entries()) {
        const active = key === activeNav;
        btn.classList.toggle("is-active", active);
        if (active) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute?.("aria-current");
      }
    }

    function setActiveNav(next) {
      activeNav = next;
      page = 0;
      syncNavigation();
      if (next === "templates") {
        renderTemplateGallery();
        void refreshUserTemplates();
      } else {
        render();
      }
    }

    function setViewMode(next) {
      if (next !== "list" && next !== "grid") return;
      viewMode = next;
      render();
    }

    function render() {
      syncNavigation();
      const list = filteredRecents();
      const pages = totalPagesFor(list);
      previewBoxes = [];
      page = pages === 0 ? 0 : Math.min(page, pages - 1);
      clear(track);
      recentSection.classList.toggle("is-empty", list.length === 0);
      const emptyMsg = activeNav === "starred"
        ? "중요 문서 없음"
        : activeNav === "trash"
          ? "휴지통 비어 있음"
          : "";
      recentEmpty.textContent = emptyMsg;
      recentEmpty.hidden = list.length > 0 || !emptyMsg;
      const items = activeNav === "recent"
        ? list
        : list.slice(page * RECENT_PER_PAGE, (page + 1) * RECENT_PER_PAGE);
      if (items.length > 0) {
        for (const entry of items) add(track, recentRow(entry));
        if (activeNav !== "recent") {
          for (let i = items.length; i < RECENT_PER_PAGE; i += 1) add(track, placeholderCard());
        }
      }
      updateControls(list);
      paintIcons(recentSection);
      startPreviews();
    }

    function changePage(direction) {
      const list = filteredRecents();
      const next = page + direction;
      if (next < 0 || next >= totalPagesFor(list)) return;
      page = next;
      render();
    }
    prevButton.addEventListener("click", () => changePage(-1));
    nextButton.addEventListener("click", () => changePage(1));

    // ---- Recovery section -------------------------------------------------------------------

    function recoveryCard(entry) {
      const card = element("div", "home-recovery-card");
      card.dataset.recoveryId = entry.id;
      card.dataset.kind = entry.module || "";
      const info = element("div", "home-recovery-info");
      const title = element("div", "home-recovery-name", entry.title || "제목 없음");
      const when = host.__CONSORSOFFICE_WORKSPACE_RECOVERY__?.formatSavedAt?.(entry.savedAt) || "";
      const kindText = KIND_LABELS[entry.module] || entry.module || "";
      const meta = element("div", "home-recovery-meta", when ? `${kindText} · ${when}` : kindText);
      add(info, title, meta);
      const rowActions = element("div", "home-recovery-actions");
      const restoreBtn = button("home-recovery-btn is-primary", "복구");
      restoreBtn.dataset.recoveryRestore = entry.id;
      onClick(restoreBtn, () => onRecover(entry));
      const deleteBtn = button("home-recovery-btn", "삭제");
      deleteBtn.dataset.recoveryDelete = entry.id;
      onClick(deleteBtn, () => onDiscardRecovery(entry.id));
      add(rowActions, restoreBtn, deleteBtn);
      add(card, info, rowActions);
      return card;
    }

    function renderRecoveries() {
      clear(recoveryList);
      recoverySection.hidden = recoveries.length === 0;
      for (const entry of recoveries) add(recoveryList, recoveryCard(entry));
    }

    function setRecents(entries) {
      recents = Array.isArray(entries) ? entries : [];
      syncStoredState();
      reconcileDismissed(recents);
      render();
    }

    function setRecoveries(entries) {
      recoveries = Array.isArray(entries) ? entries : [];
      renderRecoveries();
    }

    function mount(container) {
      const menuBar = container.querySelector(":scope > #menu-bar");
      container.insertBefore(root, menuBar ? menuBar.nextSibling : container.firstChild);
      renderFeaturedTemplates();
      renderTemplateGallery();
      paintIcons(root);
      renderRecoveries();
      render();
    }

    return {
      root,
      mount,
      setRecents,
      setRecoveries,
      undismissRecent,
      show: () => { root.hidden = false; },
      hide: () => { root.hidden = true; },
    };
  }

  host.__CONSORSOFFICE_HOME_UNDISMISS__ = undismissStoredRecent;
  host.__CONSORSOFFICE_CREATE_HOME_SCREEN__ = createHomeScreen;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
