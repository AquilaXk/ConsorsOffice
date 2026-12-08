// EasyOffice 코파일럿 대화 스레드 뷰 및 스크롤 추적기 (PD-388, PD-476).

(function (host) {
  "use strict";

  const TIME_BUCKETS = Object.freeze([
    { unit: "day", seconds: 86_400 },
    { unit: "hour", seconds: 3_600 },
    { unit: "minute", seconds: 60 },
    { unit: "second", seconds: 0 },
  ]);
  const koRelFormatter = new Intl.RelativeTimeFormat("ko", { numeric: "auto" });
  const BOTTOM_SNAP_PX = 2;

  /** 시각 `at`을 `now` 기준 한국어 상대 시각 문자열로 바꾼다(1분 미만은 "지금"). */
  function relativeTime(at, now = Date.now()) {
    const elapsedSec = Math.max(0, Math.round((now - at) / 1000));
    for (const bucket of TIME_BUCKETS) {
      if (elapsedSec >= bucket.seconds) {
        const delta = bucket.seconds > 0 ? -Math.floor(elapsedSec / bucket.seconds) : 0;
        return koRelFormatter.format(delta, bucket.unit);
      }
    }
    return koRelFormatter.format(0, "second");
  }

  function formatWorkSummary(msg) {
    if (msg.pending) return "작업 중";
    const secs = Math.max(1, Math.round((msg.durationMs || 0) / 1000));
    return `${secs}초 동안 작업`;
  }

  /**
   * 대화 한 턴의 DOM 트리를 조립한다. 턴별 상태(`stepsOpen`, `feedback`, `entered`)는 메시지 객체에
   * 보관하고, 편집 검토·위치 이동·재전송·되돌리기는 `hooks`로 위임한다.
   */
  function createThreadView({ document, copilotActions, editMode, mkEl, hooks }) {
    const icons = host.__EASYOFFICE_ICONS__;
    const feedback = host.__EASYOFFICE_COPILOT_FEEDBACK__;
    const reasonMenuEl = document.getElementById("copilot-feedback-menu");
    const reasonPopover = reasonMenuEl
      ? host.__EASYOFFICE_COPILOT_POPUP__.createAnchoredMenu({ document, menu: reasonMenuEl })
      : null;

    function buildIconButton(className, iconName, label, handler) {
      const btn = mkEl("button", className);
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      icons.setIcon(document, btn, iconName);
      if (handler) btn.addEventListener("click", handler);
      return btn;
    }

    function buildActionChip(className, label, turn, action, handler) {
      const btn = mkEl("button", className, label);
      btn.type = "button";
      btn.dataset.turn = turn.id;
      btn.dataset.copilotAction = action;
      btn.disabled = hooks.actionDisabled(action, turn);
      btn.addEventListener("click", handler);
      return btn;
    }

    function buildCopyAction(readText) {
      return buildIconButton("eo-copilot-meta-btn", "copy", "복사", () => {
        const cb = document.defaultView?.navigator?.clipboard;
        Promise.resolve(cb?.writeText(readText())).then(
          () => hooks.notify("복사했습니다"),
          () => hooks.notify("복사하지 못했습니다"),
        );
      });
    }

    function buildTimestamp(msg) {
      const span = mkEl("span", "eo-copilot-meta-time", relativeTime(msg.at));
      span.dataset.at = String(msg.at);
      return span;
    }

    function buildReasonOptions(msg) {
      return feedback.getTagsForRating("down").map((entry) => {
        const btn = mkEl("button", "eo-copilot-reason-option");
        btn.type = "button";
        btn.dataset.tag = entry.key;
        btn.setAttribute("role", "menuitem");
        const selected = msg.feedback === "down" && msg.feedbackTag === entry.key;
        btn.setAttribute("aria-pressed", selected ? "true" : "false");
        icons.setIcon(document, btn, entry.icon);
        btn.appendChild(mkEl("span", undefined, entry.label));
        btn.addEventListener("click", () => {
          if (msg.feedback !== "down") feedback.rate(msg, "down");
          feedback.pickTag(msg, entry.key);
          hooks.rerender();
        });
        return btn;
      });
    }

    function buildRatingCluster(msg) {
      const toggleRating = (kind) => () => {
        feedback.rate(msg, kind);
        hooks.rerender();
      };
      const makeBtn = (kind, icon, label) => {
        const btn = buildIconButton("eo-copilot-meta-btn", icon, label);
        btn.dataset.feedback = kind;
        btn.setAttribute("aria-pressed", msg.feedback === kind ? "true" : "false");
        return btn;
      };

      if (msg.feedback === "up") {
        const up = makeBtn("up", "thumbs-up", "좋아요");
        up.addEventListener("click", toggleRating("up"));
        return [up];
      }
      if (msg.feedback === "down") {
        const down = makeBtn("down", "thumbs-down", "싫어요");
        down.addEventListener("click", toggleRating("down"));
        return [down];
      }

      const up = makeBtn("up", "thumbs-up", "좋아요");
      up.addEventListener("click", toggleRating("up"));
      const down = makeBtn("down", "thumbs-down", "싫어요");
      down.setAttribute("aria-haspopup", "menu");
      down.setAttribute("aria-expanded", "false");
      down.addEventListener("click", () => {
        if (reasonPopover) reasonPopover.open(down, buildReasonOptions(msg));
        else toggleRating("down")();
      });
      return [up, down];
    }

    function buildWorkDisclosure(msg) {
      const steps = Array.isArray(msg.steps) ? msg.steps : [];
      if (steps.length === 0 && !msg.reasoning) return null;

      const root = mkEl("div", "eo-copilot-steps");
      const toggle = mkEl("button", "eo-copilot-steps-toggle");
      toggle.type = "button";
      toggle.dataset.running = msg.pending ? "true" : "false";

      const badge = mkEl("span", "eo-copilot-steps-status");
      icons.setIcon(document, badge, msg.pending ? "loader" : "check");
      const caret = mkEl("span", "eo-copilot-steps-caret");
      icons.setIcon(document, caret, "chevron-right");
      toggle.replaceChildren(badge, mkEl("span", "eo-copilot-steps-label", formatWorkSummary(msg)), caret);

      const panel = mkEl("div", "eo-copilot-steps-panel");
      if (msg.reasoning) panel.appendChild(mkEl("div", "eo-copilot-reasoning", msg.reasoning));
      if (steps.length > 0) {
        const ul = mkEl("ul", "eo-copilot-steps-list");
        for (const item of steps) ul.appendChild(mkEl("li", undefined, item));
        panel.appendChild(ul);
      }

      const syncFold = () => {
        toggle.setAttribute("aria-expanded", msg.stepsOpen ? "true" : "false");
        panel.hidden = !msg.stepsOpen;
      };
      toggle.addEventListener("click", () => {
        msg.stepsOpen = !msg.stepsOpen;
        syncFold();
      });
      syncFold();

      root.replaceChildren(toggle, panel);
      return root;
    }

    function buildChipStrip(msg) {
      const locations = Array.isArray(msg.locations) ? msg.locations : [];
      const reviews = editMode.reviewActions(msg.change);
      const canUndo = !msg.undone && copilotActions.hasUndoEntry(msg.id) && msg.change?.state !== "draft";
      const canRegenerate = !msg.pending && Boolean(msg.request) && hooks.isLastTurn(msg);
      if (locations.length === 0 && reviews.length === 0 && !canUndo && !canRegenerate) return null;

      const strip = mkEl("div", "eo-copilot-chip-row");
      for (const [action, label] of reviews) {
        strip.appendChild(buildActionChip(
          "eo-copilot-chip-btn eo-copilot-review-btn",
          label,
          msg,
          action,
          () => void hooks.review[action](msg),
        ));
      }
      for (const loc of locations) {
        const btn = mkEl("button", "eo-copilot-loc-chip");
        btn.type = "button";
        btn.replaceChildren(hooks.locationIcon(loc.module), mkEl("span", undefined, loc.label));
        btn.addEventListener("click", () => hooks.locate(loc));
        strip.appendChild(btn);
      }
      if (canUndo) {
        strip.appendChild(buildActionChip("eo-copilot-undo-btn", "실행 취소", msg, "undo", () => hooks.undo(msg)));
      }
      if (canRegenerate) {
        strip.appendChild(buildActionChip("eo-copilot-chip-btn", "다시 생성", msg, "regenerate", () => void hooks.regenerate()));
      }
      return strip;
    }

    function buildUserRow(msg) {
      const row = mkEl("div", "eo-copilot-row eo-copilot-row--user");
      const bubble = mkEl("div", "eo-copilot-msg eo-copilot-msg--user");
      bubble.appendChild(mkEl("div", "eo-copilot-msg-text", msg.text));

      const meta = mkEl("div", "eo-copilot-meta eo-copilot-meta--user");
      const resend = buildIconButton("eo-copilot-meta-btn eo-copilot-resend-btn", "rotate-ccw", "다시 보내기", () => hooks.resend(msg));
      resend.disabled = hooks.isBusy();
      meta.replaceChildren(buildTimestamp(msg), buildCopyAction(() => msg.text), resend);

      row.replaceChildren(bubble, meta);
      return row;
    }

    function buildAssistantRow(msg) {
      const row = mkEl("div", "eo-copilot-row eo-copilot-row--assistant");
      const body = mkEl("div", "eo-copilot-msg eo-copilot-msg--assistant");

      const disclosure = buildWorkDisclosure(msg);
      if (disclosure) body.appendChild(disclosure);

      if (msg.updatedInPlace && !msg.undone) {
        const notice = mkEl("div", "eo-copilot-inplace-row");
        notice.replaceChildren(hooks.checkIcon(), mkEl("span", undefined, "제자리에서 업데이트됨"));
        body.appendChild(notice);
      }

      if (msg.reply) {
        const replyBox = mkEl("div", msg.error ? "eo-copilot-reply eo-copilot-reply--error" : "eo-copilot-reply");
        replyBox.dataset.turnReply = msg.id;
        hooks.renderReply(replyBox, msg.reply, msg.error);
        body.appendChild(replyBox);
      }

      if (msg.pending) {
        body.appendChild(mkEl("div", "eo-copilot-loading eo-copilot-shimmer", "응답을 기다리는 중…"));
      }

      if (msg.change?.state === "pending") {
        body.appendChild(copilotActions.renderChangeList(msg.change.changes, (loc) => hooks.locate(loc)));
      } else if (editMode.isDiscarded(msg.change)) {
        body.appendChild(mkEl("div", "eo-copilot-inplace-row", editMode.DISCARDED_LABEL));
      }

      const chips = buildChipStrip(msg);
      if (chips) body.appendChild(chips);
      row.appendChild(body);

      if (!msg.pending && msg.reply) {
        const footer = mkEl("div", "eo-copilot-meta eo-copilot-meta--footer");
        footer.replaceChildren(
          buildCopyAction(() => msg.reply),
          ...buildRatingCluster(msg),
          buildTimestamp(msg),
        );
        row.appendChild(footer);
      }
      return row;
    }

    function renderTurn(msg) {
      const row = msg.role === "user" ? buildUserRow(msg) : buildAssistantRow(msg);
      if (!msg.entered) {
        msg.entered = true;
        row.classList.add("is-entering");
      }
      return row;
    }

    function sync(threadEl) {
      const now = Date.now();
      for (const el of threadEl.querySelectorAll("[data-at]")) {
        el.textContent = relativeTime(Number(el.dataset.at), now);
      }
      const busy = hooks.isBusy();
      for (const btn of threadEl.querySelectorAll(".eo-copilot-resend-btn")) {
        btn.disabled = busy;
      }
    }

    return { renderTurn, sync };
  }

  /** 대화 뷰포트의 맨 아래 도달 여부를 추적하고 즉시/부드러운 스크롤을 제어한다. */
  function createScrollControl({ document }) {
    const getBody = () => document.getElementById("copilot-body");
    const getButton = () => document.getElementById("btn-copilot-scroll-bottom");

    function move(top, smooth) {
      const body = getBody();
      if (!body) return;
      body.style.scrollBehavior = smooth ? "" : "auto";
      body.scrollTop = top;
      body.style.scrollBehavior = "";
    }

    function sync() {
      const body = getBody();
      const btn = getButton();
      if (!body || !btn) return;
      const remaining = body.scrollHeight - body.scrollTop - body.clientHeight;
      btn.hidden = remaining <= BOTTOM_SNAP_PX;
    }

    function bind() {
      getBody()?.addEventListener("scroll", sync);
      getButton()?.addEventListener("click", () => move(getBody()?.scrollHeight || 0, true));
    }

    return { jumpTo: (top) => move(top, false), sync, bind };
  }

  host.__EASYOFFICE_COPILOT_THREAD_VIEW__ = { createThreadView, createScrollControl, relativeTime };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
