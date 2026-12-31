(function (host) {
  "use strict";

  // Update notice (PD-103): a small card in the bottom left corner of a window when a newer release
  // exists, with a button that installs it and restarts the app, and one that opens the release page
  // in the default browser. The shell does everything else (the daily check, the signed download,
  // the refusal while any window has unsaved changes, the install and the restart); this module asks
  // it to start, shows the state it reports and polls it while a download or install runs.
  //
  // Adapted from the reference app `apps/studio-host/src/ui/update-notice.ts` (MIT, Copyright (c) 2025-2026
  // Edward Kim; see THIRD_PARTY_NOTICES.md): the same card structure and class names (`update-notice`,
  // `update-notice__title|body|meta|error|actions|button`), the same states (available, downloading,
  // error), the progress text and the "dismissed per version" rule. TypeScript rewritten as
  // JavaScript; the page polls the shell instead of receiving an event; the install and the restart
  // are one action ("설치하고 다시 시작"), so there is no separate ready state; added: the release
  // page button (installations the signed install does not cover), an "installed" state for a
  // restart held back by unsaved changes, and the title bar button left of Copilot (PD-509, PD-510).
  // The title bar button shows "업데이트 설치" and swaps to "설치하고 다시 시작" on hover or keyboard
  // focus; it reads the same view and calls the same install action, with no timer or update state of
  // its own.

  // The first look waits until the window has finished starting; the shell checks in the background
  // right after start, so it looks again once more when the network answer has had time to arrive.
  const FIRST_LOOK_DELAY_MS = 3000;
  const RECHECK_DELAY_MS = 15000;
  // While a check, download or install runs the shell is asked for the progress this often.
  const WATCH_INTERVAL_MS = 700;
  const ESCAPE_KEY = "Escape";
  const STATUSES = ["available", "checking", "up-to-date", "check-error", "downloading", "installing", "installed", "error"];
  // A card the user may hide; the progress of a running check or install stays visible.
  const DISMISSIBLE = ["available", "up-to-date", "check-error", "installed", "error"];

  function el(document, tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function createUpdateNotice(deps) {
    const { document, bridge } = deps;
    const env = deps.env || host;
    const root = el(document, "div", "update-notice");
    root.hidden = true;
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "업데이트 알림");
    const title = el(document, "h2", "update-notice__title");
    const body = el(document, "p", "update-notice__body");
    const meta = el(document, "p", "update-notice__meta");
    const error = el(document, "p", "update-notice__error");
    error.hidden = true;
    const actions = el(document, "div", "update-notice__actions");
    for (const child of [title, body, meta, error, actions]) root.appendChild(child);
    const pillLabel = (modifier, text) => {
      const node = el(document, "span", "update-pill__label update-pill__label--" + modifier);
      node.textContent = text;
      return node;
    };
    const pill = el(document, "button", "update-pill");
    pill.type = "button";
    pill.dataset.label = "idle";
    pill.appendChild(pillLabel("idle", "업데이트 설치"));
    pill.appendChild(pillLabel("action", "설치하고 다시 시작"));
    pill.hidden = true;
    const showPillLabel = (on) => {
      pill.dataset.label = on ? "action" : "idle";
    };
    pill.addEventListener("mouseenter", () => showPillLabel(true));
    pill.addEventListener("mouseleave", () => showPillLabel(false));
    pill.addEventListener("focus", () => showPillLabel(true));
    pill.addEventListener("blur", () => showPillLabel(false));
    pill.addEventListener("click", () => void installUpdate());

    let view = { status: "idle", version: null, enabled: true, supported: false, downloadedBytes: null, totalBytes: null, message: null };
    let dismissedKey = null;
    let pending = false;
    let watching = false;
    let refreshed = false;
    // An action failure (release page or start install) belongs to the state it happened in; a shell
    // state change clears it so an old sentence never sits on the next card.
    let actionError = null;
    const boundTriggers = new WeakSet();

    const noticeKey = () => (DISMISSIBLE.includes(view.status) ? view.status + ":" + view.version : null);

    function button(label, primary, onClick) {
      const node = el(document, "button", "update-notice__button" + (primary ? " update-notice__button--primary" : ""));
      node.type = "button";
      node.textContent = label;
      node.disabled = pending;
      node.addEventListener("click", onClick);
      return node;
    }

    function dismiss() {
      if (!DISMISSIBLE.includes(view.status)) return;
      dismissedKey = noticeKey();
      render();
    }

    function showError(err) {
      actionError = err?.message || String(err);
    }

    async function openReleasePage() {
      if (pending) return;
      pending = true;
      actionError = null;
      render();
      try {
        await bridge.openReleasePage();
      } catch (err) {
        showError(err);
      }
      pending = false;
      render();
    }

    async function checkForUpdates() {
      if (pending) return;
      const aboutDialog = document.getElementById("about-dialog");
      if (aboutDialog?.open && typeof aboutDialog.close === "function") aboutDialog.close();
      dismissedKey = null;
      actionError = null;
      pending = true;
      render();
      try {
        setView(await bridge.checkForUpdates());
      } catch (err) {
        const msg = err?.message || String(err);
        if (view.status === "idle" || view.status === "up-to-date" || view.status === "check-error") {
          actionError = null;
          view = {
            ...view,
            status: "check-error",
            version: view.version || "",
            message: msg,
          };
        } else {
          showError(err);
        }
      }
      pending = false;
      render();
    }

    // The shell refuses while a window has unsaved changes and says so; that text is shown here.
    async function installUpdate() {
      if (pending) return;
      pending = true;
      actionError = null;
      render();
      try {
        setView(await bridge.installUpdate());
      } catch (err) {
        showError(err);
      }
      pending = false;
      render();
    }

    function formatBytes(bytes) {
      if (bytes < 1024) return bytes + " B";
      if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
      return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    }

    function progressText() {
      const done = view.downloadedBytes;
      if (done === null) return "";
      if (view.totalBytes && view.totalBytes > 0) {
        const percent = Math.max(0, Math.min(100, Math.round((done / view.totalBytes) * 100)));
        return formatBytes(done) + " / " + formatBytes(view.totalBytes) + " (" + percent + "%)";
      }
      return formatBytes(done) + " 다운로드됨";
    }

    function setText(node, text) {
      node.textContent = text || "";
      node.hidden = !text;
    }

    function isBusy() {
      return pending || view.status === "checking" || view.status === "downloading" || view.status === "installing";
    }

    function bindCheckTrigger(item) {
      if (!item || boundTriggers.has(item)) return;
      boundTriggers.add(item);
      item.addEventListener("click", () => {
        if (item.getAttribute("aria-disabled") === "true" || (item.tagName === "BUTTON" && item.disabled)) return;
        for (const open of document.querySelectorAll(".menu-item.open")) open.classList.remove("open");
        void checkForUpdates();
      });
    }

    function syncCheckTriggers() {
      const busy = isBusy();
      for (const item of document.querySelectorAll("[data-update-check-now]")) {
        item.hidden = !view.supported;
        if (busy) item.setAttribute("aria-disabled", "true");
        else item.removeAttribute("aria-disabled");
        if (item.tagName === "BUTTON") item.disabled = busy;
      }
    }

    function renderToggles() {
      for (const item of document.querySelectorAll("[data-update-check-toggle]")) {
        item.hidden = !view.supported;
        item.setAttribute("aria-checked", String(view.enabled));
      }
      syncCheckTriggers();
    }

    function render() {
      renderToggles();
      const key = noticeKey();
      const shown = view.status !== "idle" && (key === null || key !== dismissedKey);
      const showPill = shown && view.status === "available";
      pill.hidden = !showPill;
      if (!showPill) showPillLabel(false);
      if (showPill) {
        pill.disabled = pending;
        pill.title = "새 버전 " + view.version + " 사용 가능";
      }
      if (!shown) {
        root.hidden = true;
        return;
      }
      root.hidden = false;
      root.dataset.state = view.status;
      setText(error, actionError || (view.status === "available" ? view.message : "") || "");
      const releaseButton = () => button("릴리스 페이지", false, () => void openReleasePage());
      const laterButton = (label) => button(label, false, dismiss);
      if (view.status === "available") {
        title.textContent = "새 버전 " + view.version + " 사용 가능";
        body.textContent = "";
        setText(meta, "");
        actions.replaceChildren(button("설치하고 다시 시작", true, () => void installUpdate()), releaseButton(), laterButton("나중에"));
      } else if (view.status === "checking") {
        title.textContent = "업데이트 확인 중";
        body.textContent = "새 버전을 확인하고 있습니다.";
        setText(meta, "");
        actions.replaceChildren();
      } else if (view.status === "up-to-date") {
        title.textContent = "최신 버전입니다";
        body.textContent = "현재 버전 " + view.version;
        setText(meta, "");
        actions.replaceChildren(laterButton("닫기"));
      } else if (view.status === "check-error") {
        title.textContent = "업데이트 확인 실패";
        body.textContent = view.message || "업데이트 정보를 가져오지 못했습니다.";
        setText(meta, "");
        actions.replaceChildren(button("다시 시도", true, () => void checkForUpdates()), laterButton("닫기"));
      } else if (view.status === "downloading") {
        title.textContent = "버전 " + view.version + " 준비 중";
        body.textContent = "업데이트 파일을 내려받고 있습니다.";
        setText(meta, progressText());
        actions.replaceChildren();
      } else if (view.status === "installing") {
        title.textContent = "버전 " + view.version + " 설치 중";
        body.textContent = "설치가 끝나면 앱이 다시 시작됩니다. 잠시 기다려 주세요.";
        setText(meta, "");
        actions.replaceChildren();
      } else if (view.status === "installed") {
        title.textContent = "버전 " + view.version + " 설치 완료";
        body.textContent = "저장하지 않은 변경 사항이 있어 다시 시작하지 않았습니다. 저장한 뒤 앱을 다시 시작하세요.";
        setText(meta, "");
        actions.replaceChildren(laterButton("닫기"));
      } else {
        title.textContent = "버전 " + view.version + " 업데이트 실패";
        body.textContent = view.message || "업데이트를 설치하지 못했습니다.";
        setText(meta, "");
        actions.replaceChildren(button("다시 시도", true, () => void installUpdate()), releaseButton(), laterButton("닫기"));
      }
      watch();
    }

    function setView(next) {
      const count = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
      const status = STATUSES.includes(next?.status) && typeof next?.version === "string" ? next.status : "idle";
      const version = typeof next?.version === "string" ? next.version : null;
      if (status !== view.status || version !== view.version) actionError = null;
      view = {
        status,
        version,
        enabled: next?.enabled !== false,
        supported: next?.supported === true,
        downloadedBytes: count(next?.downloadedBytes),
        totalBytes: count(next?.totalBytes),
        message: typeof next?.message === "string" ? next.message : null,
      };
      render();
    }

    // Looks again soon while a check, download or install runs (one timer at a time).
    function watch() {
      if (watching || (view.status !== "checking" && view.status !== "downloading" && view.status !== "installing")) return;
      watching = true;
      env.setTimeout(() => {
        watching = false;
        void refresh();
      }, WATCH_INTERVAL_MS);
    }

    async function refresh() {
      refreshed = true;
      try {
        setView(await bridge.getUpdateNotice());
      } catch {
        setView(null);
      }
    }

    async function toggleCheck() {
      try {
        setView(await bridge.setUpdateCheck(!view.enabled));
      } catch {
        // the switch stays as it was
      }
    }

    function bind() {
      const titlebarActions = document.querySelector(".topbar-actions");
      if (titlebarActions) {
        const copilot = titlebarActions.querySelector("#btn-copilot-toggle");
        titlebarActions.insertBefore(pill, copilot || titlebarActions.firstChild);
      }
      document.body.appendChild(root);
      root.addEventListener("keydown", (event) => {
        if (event.key === ESCAPE_KEY) dismiss();
      });
      for (const item of document.querySelectorAll("[data-update-check-toggle]")) {
        item.addEventListener("click", () => {
          for (const open of document.querySelectorAll(".menu-item.open")) open.classList.remove("open");
          void toggleCheck();
        });
      }
      for (const item of document.querySelectorAll("[data-update-check-now]")) {
        bindCheckTrigger(item);
      }
      const bindAboutTrigger = () => {
        const btn = document.getElementById("btn-about-update-check");
        if (btn) bindCheckTrigger(btn);
        syncCheckTriggers();
        if (!refreshed) void refresh();
      };
      const lazy = env.__CONSORSOFFICE_DIALOG_LAZY__ || host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("about-dialog", bindAboutTrigger, document);
      else bindAboutTrigger();
      env.setTimeout(() => void refresh(), FIRST_LOOK_DELAY_MS);
      env.setTimeout(() => void refresh(), RECHECK_DELAY_MS);
      env.addEventListener?.("focus", () => void refresh());
    }

    return { bind, refresh, getView: () => ({ ...view }), root };
  }

  host.__CONSORSOFFICE_CREATE_UPDATE_NOTICE__ = createUpdateNotice;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
