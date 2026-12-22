(function (host) {
  "use strict";

  // 파일 백스테이지(5단계 C08): DOC·SHEET·SLIDE 창의 파일 탭은 창 전체를 로컬 항목만의 백스테이지로 바꾼다.
  // 왼쪽 항목은 기존 숨김 메뉴 명령을 그대로 호출하고, 최근 문서와 내 컴퓨터만 실제 원본을 쓴다.
  // 클라우드·계정·전자 메일 항목은 두지 않는다. Esc와 뒤로 화살표로 닫고 이전 화면과 초점으로 돌아온다.

  const document = host.document;
  if (!document) return;

  const KIND_ICON = Object.freeze({
    DOC: "file-doc", PAGES: "file-pages", HWP: "file-hwp", SHEET: "file-sheet", SLIDE: "file-slide",
    BASE: "file-base", BOARD: "file-board", PDF: "file-pdf",
  });
  const KIND_LABEL = Object.freeze({
    DOC: "문서", PAGES: "Pages 문서", HWP: "HWP 문서", SHEET: "스프레드시트", SLIDE: "프레젠테이션",
    BASE: "데이터베이스", BOARD: "보드", PDF: "PDF",
  });
  const FILTERS = Object.freeze({
    DOC: { label: "WORD만 보기", kinds: ["DOC", "PAGES", "HWP"] },
    PAGES: { label: "PAGES만 보기", kinds: ["PAGES"] },
    SHEET: { label: "SHEET만 보기", kinds: ["SHEET"] },
    SLIDE: { label: "SLIDE만 보기", kinds: ["SLIDE"] },
  });

  let isOpen = false;
  let action = "open";
  let filterOn = false;
  let recentEntries = [];
  let opener = null;
  let inerted = null;
  let bound = false;

  const $ = (id) => document.getElementById(id);
  const overlay = () => $("eo-file-backstage");
  const currentModule = () => $("app")?.dataset?.module || "DOC";
  const currentKind = () => {
    const mod = currentModule();
    return mod === "DOC" && $("app")?.dataset?.docFlavor === "pages" ? "PAGES" : mod;
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function iconNode(name) {
    const span = el("span", "file-backstage-recent-icon");
    span.dataset.icon = name;
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  function clear(node) {
    while (node?.firstChild) node.firstChild.remove();
  }

  function matchesModule(node, module) {
    const kinds = String(node?.dataset?.kinds || "").split(/\s+/).filter(Boolean);
    return kinds.length === 0 || kinds.includes(module);
  }

  function findMenu(selector, module) {
    const nodes = [...document.querySelectorAll(selector)].filter((node) => matchesModule(node, module));
    return nodes.find((node) => !node.hidden && node.getAttribute("aria-disabled") !== "true")
      || nodes.find((node) => node.getAttribute("aria-disabled") !== "true")
      || nodes[0]
      || null;
  }

  function closeMenus() {
    host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
  }

  // The page's own menu items stay in the DOM as the single command table; the backstage runs them.
  function runMenu(selector, module = currentModule()) {
    const item = findMenu(selector, module);
    if (!item || item.getAttribute("aria-disabled") === "true" || item.disabled) return false;
    close();
    item.click();
    return true;
  }

  function loadRecents() {
    const bridge = host.__CONSORSOFFICE_WINDOW_BRIDGE__?.instance;
    if (!bridge) return Promise.resolve([]);
    const refresh = typeof bridge.refreshRecents === "function" ? bridge.refreshRecents() : Promise.resolve(bridge.getRecents?.() || []);
    return Promise.resolve(refresh).then((entries) => {
      recentEntries = Array.isArray(entries) ? entries : [];
      return recentEntries;
    }).catch(() => {
      recentEntries = [];
      return recentEntries;
    });
  }

  function openRecent(id) {
    const bridge = host.__CONSORSOFFICE_WINDOW_BRIDGE__?.instance;
    if (!bridge || typeof bridge.openRecent !== "function") return;
    Promise.resolve(bridge.openRecent(id)).catch((err) => {
      const fb = $("status-command-feedback");
      if (fb) fb.textContent = "최근 문서 열기 실패: " + (err?.message || err);
    });
  }

  function formatRecentTime(raw) {
    if (raw === undefined || raw === null || raw === "") return "";
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed) return "";
      if (!/^\d+$/.test(trimmed)) return trimmed;
      raw = Number(trimmed);
    }
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return "";
    const d = new Date(Math.floor(raw));
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    const h24 = d.getHours();
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${h24 < 12 ? "오전" : "오후"} ${h24 % 12 || 12}:${pad(d.getMinutes())}`;
  }

  function renderRecentList(container, module) {
    clear(container);
    const kinds = FILTERS[module]?.kinds || [];
    const entries = filterOn ? recentEntries.filter((entry) => kinds.includes(entry.kind)) : recentEntries;
    if (entries.length === 0) {
      container.appendChild(el("div", "file-backstage-empty", "최근 문서가 없습니다"));
      return;
    }
    for (const entry of entries) {
      const item = el("button", "file-backstage-recent-item");
      item.type = "button";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.dataset.recentId = entry.id;
      item.title = entry.name;
      item.appendChild(iconNode(KIND_ICON[entry.kind] || "file-doc"));
      const text = el("span", "file-backstage-recent-text");
      text.appendChild(el("span", "file-backstage-recent-name", entry.name));
      text.appendChild(el("span", "file-backstage-recent-meta", entry.path || KIND_LABEL[entry.kind] || ""));
      item.appendChild(text);
      const when = formatRecentTime(entry.modifiedAt ?? entry.savedAt);
      item.appendChild(el("span", "file-backstage-recent-time", when));
      item.addEventListener("click", () => {
        close();
        openRecent(entry.id);
      });
      container.appendChild(item);
    }
  }

  function renderOpen(content, module) {
    const wrap = el("div", "file-backstage-open");
    const center = el("div", "file-backstage-center");
    const recentBtn = el("button", "file-backstage-center-item");
    recentBtn.type = "button";
    recentBtn.setAttribute("aria-current", "page");
    recentBtn.appendChild(iconNode("history"));
    recentBtn.appendChild(el("span", "", "최근 문서"));
    recentBtn.addEventListener("click", () => {
      filterOn = false;
      render();
    });
    const computerBtn = el("button", "file-backstage-center-item");
    computerBtn.type = "button";
    computerBtn.appendChild(iconNode("monitor"));
    computerBtn.appendChild(el("span", "", "내 컴퓨터"));
    computerBtn.addEventListener("click", () => runMenu('.md-item[data-file-open="true"]', module));
    center.appendChild(recentBtn);
    center.appendChild(computerBtn);
    wrap.appendChild(center);

    const recent = el("div", "file-backstage-recent");
    const head = el("div", "file-backstage-recent-head");
    head.appendChild(el("h3", "file-backstage-recent-title", "최근 문서"));
    const filterDef = FILTERS[module];
    if (filterDef) {
      const label = el("label", "file-backstage-filter");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = "eo-backstage-filter";
      input.checked = filterOn;
      input.addEventListener("change", () => {
        filterOn = Boolean(input.checked);
        renderRecentList(list, module);
      });
      label.appendChild(input);
      label.appendChild(el("span", "", filterDef.label));
      head.appendChild(label);
    }
    recent.appendChild(head);
    const list = el("div", "file-backstage-recent-list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "최근 문서 목록");
    renderRecentList(list, module);
    recent.appendChild(list);
    wrap.appendChild(recent);
    content.appendChild(wrap);
  }

  function renderPanelList(content, title, items) {
    const list = el("div", "file-backstage-panel-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", title);
    for (const item of items) {
      const btn = el("button", "file-backstage-panel-item");
      btn.type = "button";
      const iconName = item.icon || "file-doc";
      btn.appendChild(iconNode(iconName));
      btn.appendChild(el("span", "", item.label));
      btn.addEventListener("click", () => {
        close();
        item.run();
      });
      list.appendChild(btn);
    }
    content.appendChild(list);
  }

  function renderNew(content, kind) {
    const items = [];
    if (kind === "PAGES") {
      const chooser = findMenu('.md-item[data-studio-menu-cmd="doc-template-new"]', "PAGES");
      if (chooser) items.push({ label: chooser.querySelector(".md-label")?.textContent?.trim() || "템플릿 선택 화면…", icon: "file-pages", run: () => chooser.click() });
    }
    for (const item of document.querySelectorAll(".studio-menubar .md-item[data-window-new]")) {
      const label = item.querySelector(".md-label")?.textContent?.trim() || item.textContent.trim();
      const kind = item.dataset.windowNew || "DOC";
      if (!label) continue;
      items.push({
        label,
        icon: KIND_ICON[kind] || "new-document",
        run: () => item.click(),
      });
    }
    renderPanelList(content, "새 문서", items);
  }

  function renderExport(content, module) {
    const items = [];
    for (const item of document.querySelectorAll(".studio-menubar .md-item[data-export-format], .studio-menubar .md-item[data-export-dialog]")) {
      if (!matchesModule(item, module)) continue;
      const label = item.querySelector(".md-label")?.textContent?.trim() || item.textContent.trim();
      if (!label) continue;
      items.push({ label, icon: "file-export-pdf", run: () => item.click() });
    }
    renderPanelList(content, "내보내기", items);
  }

  function renderPrint(content, module) {
    const items = [];
    const isPages = module === "PAGES";
    const print = findMenu('.md-item[data-studio-menu-cmd="print"]', module);
    if (print) {
      const label = print.querySelector(".md-label")?.textContent?.trim() || (isPages ? "프린트" : "인쇄");
      items.push({ label, icon: "printer", run: () => print.click() });
    }
    const preview = findMenu('.md-item[data-verify-act="print-preview"]', module);
    if (preview) {
      const label = preview.querySelector(".md-label")?.textContent?.trim() || (isPages ? "프린트 미리 보기" : "인쇄 미리 보기");
      items.push({ label, icon: "view-print", run: () => preview.click() });
    }
    renderPanelList(content, isPages ? "프린트" : "인쇄", items);
  }

  function render() {
    const root = overlay();
    const content = $("eo-backstage-content");
    if (!root || !content) return;
    const module = currentKind();
    const isPages = module === "PAGES";
    const printNav = root.querySelector('[data-backstage-action="print"]');
    if (printNav) printNav.textContent = isPages ? "프린트" : "인쇄";
    const propNav = root.querySelector('[data-backstage-action="properties"]');
    if (propNav) propNav.hidden = isPages;
    const title = $("eo-backstage-title");
    const titleText = { open: "열기", new: "새 문서", export: "내보내기", print: isPages ? "프린트" : "인쇄" }[action] || "열기";
    if (title) title.textContent = titleText;
    for (const button of root.querySelectorAll("[data-backstage-action]")) {
      if (button.dataset.backstageAction === action) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    clear(content);
    if (action === "new") renderNew(content, module);
    else if (action === "export") renderExport(content, module);
    else if (action === "print") renderPrint(content, module);
    else renderOpen(content, module);
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, root);
  }

  function runAction(next) {
    const module = currentKind();
    if (next === "save") return void runMenu('.md-item[data-studio-menu-cmd="studio-save"]', module);
    if (next === "save-as") return void runMenu('.md-item[data-studio-menu-cmd="studio-save-as"]', module);
    if (next === "properties") return void runMenu('.md-item[data-studio-menu-cmd="doc-properties"]', module);
    if (next === "options") return void runMenu('.md-item[data-studio-menu-cmd="doc-options"]', module === "PAGES" ? "DOC" : module);
    if (next === "new" || next === "open" || next === "export" || next === "print") {
      action = next;
      if (next === "open") filterOn = false;
      render();
    }
  }

  function focusables() {
    const root = overlay();
    if (!root) return [];
    return [...root.querySelectorAll("button, input, [tabindex]:not([tabindex='-1'])")]
      .filter((node) => !node.disabled && !node.hidden && node.getClientRects?.().length !== 0);
  }

  function trapTab(ev) {
    const stops = focusables();
    if (stops.length === 0) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    const outside = !overlay()?.contains(active);
    if (ev.shiftKey && (outside || active === first)) {
      ev.preventDefault?.();
      last.focus?.();
    } else if (!ev.shiftKey && (outside || active === last)) {
      ev.preventDefault?.();
      first.focus?.();
    }
  }

  function onKeyDown(ev) {
    if (!isOpen) return;
    if (ev.key === "Escape") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      close();
      return;
    }
    if (ev.key === "Tab") trapTab(ev);
  }

  function makeInert() {
    inerted = [];
    for (const child of Array.from(document.body?.children || [])) {
      if (child === overlay() || child.inert) continue;
      child.inert = true;
      inerted.push(child);
    }
  }

  function releaseInert() {
    for (const child of inerted || []) child.inert = false;
    inerted = null;
  }

  function open() {
    const root = overlay();
    if (!root || isOpen) return;
    isOpen = true;
    action = "open";
    filterOn = false;
    opener = document.activeElement;
    closeMenus();
    render();
    root.hidden = false;
    makeInert();
    document.addEventListener("keydown", onKeyDown, true);
    const selected = root.querySelector('[data-backstage-action="open"]');
    selected?.focus?.();
    void loadRecents().then(() => {
      if (isOpen && action === "open") render();
    });
  }

  function close() {
    const root = overlay();
    if (!root || !isOpen) return;
    isOpen = false;
    document.removeEventListener("keydown", onKeyDown, true);
    root.hidden = true;
    releaseInert();
    const target = opener;
    opener = null;
    target?.focus?.();
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function bind() {
    if (bound) return;
    bound = true;
    const root = overlay();
    if (!root) return;
    $("eo-backstage-back")?.addEventListener("click", () => close());
    for (const button of root.querySelectorAll("[data-backstage-action]")) {
      button.addEventListener("click", () => runAction(button.dataset.backstageAction));
    }
  }

  bind();

  host.__CONSORSOFFICE_FILE_BACKSTAGE__ = { open, close, toggle, isOpen: () => isOpen, render };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
