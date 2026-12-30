(function (host) {
  "use strict";

  // 접근성 검사 (PD-463): the window of the document, sheet and slide apps (도구 ▸ 접근성 검사, next to 문서 검사). It lists the
  // findings by class (오류, 경고, 팁); a click on a finding goes to the object and shows 추가 정보 (the official reason and the
  // recommended action) and the quick fix of the rule, when the app has a dialog for it. The window stays open while the document is
  // edited (it is not modal) and checks again `RECHECK_MS` after the last change. Reuse (구현 원칙 3단계): the rules are
  // `a11y-check-core.js`; the window is the shell's own dialog, list rows and badges of 문서 검사 (`layout-lint-ui.js`).

  const DIALOG = "a11y-check-dialog";
  const RECHECK_MS = 300;
  const MODULES = Object.freeze({ DOC: "__CONSORSOFFICE_A11Y_DOC__", SLIDE: "__CONSORSOFFICE_A11Y_SLIDE__", SHEET: "__CONSORSOFFICE_SHEET_A11Y__" });
  // The elements whose change makes the finding list stale, by app.
  const WATCHED = Object.freeze({
    DOC: ["#doc-editor"],
    SLIDE: ["#slide-canvas-layer", "#slide-title-zone", "#slide-thumb-list"],
    SHEET: ["#sheet-grid", "#sheet-viewport", "#sheet-tab-bar"],
  });
  const NO_FINDINGS = "문제가 발견되지 않았습니다.";
  const UNSUPPORTED = "접근성 검사는 문서·시트·슬라이드 창에서 사용할 수 있습니다.";

  const doc = host.document;
  if (!doc) return;
  const $ = (id) => doc.getElementById(id);
  const core = () => host.__CONSORSOFFICE_A11Y_CORE__;

  let bound = false;
  let report = null;
  let selected = -1;
  let timer = null;
  let observer = null;
  let liveTimer = null;
  let liveObserver = null;
  let liveObservedModule = "";
  let moduleCode = "";

  function activeModule() {
    return host.__CONSORSOFFICE_OFFICE_PRINT__?.getActiveModule?.() || $("app")?.dataset?.module || "DOC";
  }

  const env = () => ({ document: doc, host, editor: $("doc-editor") });

  // The source of the app: `collect(collector)`, `jump(finding)` and `fixOf(finding)`, all bound to this window's environment.
  function sourceOf(code) {
    const api = host[MODULES[code]];
    if (!api) return null;
    if (code === "SHEET") return api;
    const e = env();
    return {
      collect: (collector) => api.collect(collector, e.editor),
      jump: (finding) => api.jump(finding, e),
      fixOf: (finding) => api.fixOf(finding, e),
    };
  }

  function runCheckFor(code) {
    const source = sourceOf(code);
    if (!source) return null;
    const collector = core()?.createCollector?.();
    if (!collector) return null;
    source.collect(collector);
    return core().buildReport(collector);
  }

  function runCheck() {
    return runCheckFor(moduleCode);
  }

  // 옵션 ▸ 접근성 ▸ 작업 중 접근성 검사 계속 실행 (PD-1136, PD-1147): DOC·SHEET·SLIDE 상태 표시줄 실시간 상태 갱신.
  const STATUS_GOOD = "접근성: 계속 진행 가능";
  const STATUS_INVESTIGATE = "접근성: 조사 필요";

  function liveEnabledFor(mod) {
    if (mod === "DOC") {
      const editor = $("doc-editor");
      return editor?.dataset?.eoDocFlavor !== "pages" && host.__CONSORSOFFICE_DOC_OPTIONS__?.a11yLiveCheck?.() === true;
    }
    if (mod === "SHEET") return host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetA11yLiveCheck?.() === true;
    if (mod === "SLIDE") return host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideA11yLiveCheck?.() === true;
    return false;
  }

  function syncStatusBar() {
    const docBtn = $("status-a11y-check");
    const modBtn = $("status-module-a11y-check");
    if (!docBtn && !modBtn) return null;
    const mod = activeModule();
    const liveOn = liveEnabledFor(mod);
    const activeBtn = mod === "DOC" ? docBtn : (mod === "SHEET" || mod === "SLIDE") ? modBtn : null;
    if (docBtn && docBtn !== activeBtn) docBtn.hidden = true;
    if (modBtn && modBtn !== activeBtn) modBtn.hidden = true;
    if (!liveOn || !activeBtn) {
      if (activeBtn) activeBtn.hidden = true;
      unwatchLive();
      return null;
    }
    const r = runCheckFor(mod);
    const text = r && r.total > 0 ? STATUS_INVESTIGATE : STATUS_GOOD;
    activeBtn.textContent = text;
    activeBtn.hidden = false;
    watchLive(mod);
    return { text, total: r ? r.total : 0, module: mod };
  }

  function scheduleLiveStatus() {
    if (liveTimer !== null) host.clearTimeout(liveTimer);
    liveTimer = host.setTimeout(() => {
      liveTimer = null;
      syncStatusBar();
    }, RECHECK_MS);
  }

  function watchLive(mod) {
    if (liveObserver && liveObservedModule === mod) return;
    unwatchLive();
    const MO = doc.defaultView?.MutationObserver || host.MutationObserver;
    if (!MO) return;
    const targets = (WATCHED[mod] ?? []).map((sel) => doc.querySelector(sel)).filter(Boolean);
    if (targets.length === 0) return;
    liveObserver = new MO(scheduleLiveStatus);
    liveObservedModule = mod;
    for (const el of targets) {
      liveObserver.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
    }
  }

  function unwatchLive() {
    liveObserver?.disconnect();
    liveObserver = null;
    liveObservedModule = "";
    if (liveTimer !== null) host.clearTimeout(liveTimer);
    liveTimer = null;
  }

  function summaryText(r) {
    if (r.total === 0) return NO_FINDINGS;
    const { SEVERITY, SEVERITY_ORDER } = core();
    const parts = SEVERITY_ORDER.map((s) => `${SEVERITY[s]} ${r.counts[s]}`).join(" · ");
    return `검사 결과 ${r.total}건${r.truncated ? "(일부만 표시)" : ""} · ${parts}`;
  }

  function rowOf(item, index) {
    const rule = core().RULES[item.rule];
    const li = doc.createElement("li");
    li.className = "doc-inspect-item";
    li.dataset.rule = item.rule;
    const row = doc.createElement("button");
    row.type = "button";
    row.className = "a11y-check-row";
    row.setAttribute("aria-pressed", String(index === selected));
    const badge = doc.createElement("span");
    badge.className = "doc-inspect-badge";
    badge.dataset.kind = item.severity;
    badge.textContent = core().SEVERITY[item.severity];
    const desc = doc.createElement("span");
    desc.className = "doc-inspect-desc";
    desc.textContent = `${item.where}: ${rule.name}`;
    row.appendChild(badge);
    row.appendChild(desc);
    row.addEventListener("click", () => select(index));
    li.appendChild(row);
    return li;
  }

  function renderDetail() {
    const box = $("a11y-check-detail");
    const fixBtn = $("btn-a11y-check-fix");
    const item = report?.items[selected];
    box.replaceChildren();
    fixBtn.hidden = true;
    if (!item) return;
    const rule = core().RULES[item.rule];
    for (const [head, text] of [[core().WHY_HEADING, rule.why], [core().HOW_HEADING, rule.how]]) {
      const h = doc.createElement("div");
      h.className = "a11y-check-detail-head";
      h.textContent = head;
      const p = doc.createElement("div");
      p.className = "a11y-check-detail-text";
      p.textContent = text;
      box.appendChild(h);
      box.appendChild(p);
    }
    const fix = sourceOf(moduleCode)?.fixOf(item);
    if (fix) {
      fixBtn.textContent = fix.label;
      fixBtn.hidden = false;
    }
  }

  function render() {
    $("a11y-check-summary").textContent = summaryText(report);
    $("a11y-check-list").replaceChildren(...report.items.map(rowOf));
    renderDetail();
  }

  function select(index) {
    selected = index;
    $("a11y-check-list").querySelectorAll(".a11y-check-row").forEach((row, i) => row.setAttribute("aria-pressed", String(i === index)));
    renderDetail();
    void sourceOf(moduleCode)?.jump(report.items[index]);
  }

  // Checks again and keeps the selection when the same finding is still there.
  function refresh() {
    timer = null;
    const previous = report?.items[selected];
    const next = runCheck();
    if (!next) return;
    report = next;
    selected = previous ? report.items.findIndex((i) => i.rule === previous.rule && i.where === previous.where) : -1;
    render();
  }

  function schedule() {
    if (timer !== null) host.clearTimeout(timer);
    timer = host.setTimeout(refresh, RECHECK_MS);
  }

  function watch() {
    unwatch();
    const MO = doc.defaultView?.MutationObserver;
    if (!MO) return;
    observer = new MO(schedule);
    for (const selector of WATCHED[moduleCode] ?? []) {
      const el = doc.querySelector(selector);
      if (el) observer.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
    }
  }

  function unwatch() {
    observer?.disconnect();
    observer = null;
    if (timer !== null) host.clearTimeout(timer);
    timer = null;
  }

  function open() {
    moduleCode = activeModule();
    if (!MODULES[moduleCode]) {
      host.__CONSORSOFFICE_OFFICE_PRINT__?.notify?.(UNSUPPORTED);
      return null;
    }
    const dialog = $(DIALOG);
    report = runCheck();
    if (!dialog || !report) return null;
    selected = -1;
    render();
    const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
    if (docked?.openDocked) {
      docked.openDocked(DIALOG, doc, close);
    } else if (!dialog.open) {
      if (typeof dialog.show === "function") dialog.show();
      else dialog.open = true;
    }
    watch();
    return report;
  }

  function close() {
    const dialog = $(DIALOG);
    unwatch();
    if (!dialog?.open) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.open = false;
  }

  function bind() {
    const dialog = $(DIALOG);
    if (bound || !dialog) return;
    bound = true;
    for (const item of doc.querySelectorAll('.md-item[data-verify-act="a11y-check"], .md-item[data-verify-act="a11y-check-legacy"]')) {
      item.addEventListener("click", () => {
        host.__CONSORSOFFICE_CLOSE_MENUS__?.(doc);
        open();
      });
    }
    $("status-a11y-check")?.addEventListener("click", () => open());
    $("status-module-a11y-check")?.addEventListener("click", () => open());
    doc.addEventListener("eo-doc-options-change", () => syncStatusBar());
    doc.addEventListener("input", (ev) => {
      const mod = activeModule();
      if (!liveEnabledFor(mod)) return;
      if (mod === "DOC" && ev?.target?.closest?.("#doc-editor")) scheduleLiveStatus();
      else if (mod === "SHEET" && ev?.target?.closest?.("#pane-sheet")) scheduleLiveStatus();
      else if (mod === "SLIDE" && ev?.target?.closest?.("#pane-slide")) scheduleLiveStatus();
    });
    syncStatusBar();
    const bindDialog = () => {
      for (const closeEl of dialog.querySelectorAll("[data-dialog-close]")) closeEl.addEventListener("click", close);
      dialog.addEventListener("close", unwatch);
      $("btn-a11y-check-fix")?.addEventListener("click", () => {
        const item = report?.items[selected];
        void sourceOf(moduleCode)?.fixOf(item)?.run();
      });
    };
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, doc);
    else bindDialog();
    host.__CONSORSOFFICE_SHEET_LAYOUT__?.onChange(() => {
      if (dialog.open && moduleCode === "SHEET") schedule();
      if (activeModule() === "SHEET" && liveEnabledFor("SHEET")) scheduleLiveStatus();
    });
  }

  host.__CONSORSOFFICE_A11Y_CHECK__ = Object.freeze({ open, close, recheck: refresh, syncStatusBar });

  bind();
  doc.addEventListener("DOMContentLoaded", bind);
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
