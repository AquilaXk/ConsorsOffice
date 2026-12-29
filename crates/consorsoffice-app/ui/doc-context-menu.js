// Editor right-click context menu for DOC and Pages (#doc-context-menu, PD-493):
// contextual actions for body text, table cells, inline images, and hyperlinks with
// reading-mode / protected-document / HWP-embed guards, viewport clamping, and keyboard nav.
(function (host) {
  "use strict";

  const MENU_ID = "doc-context-menu";
  const MENU_MARGIN = 2;

  function createDocContextMenu(deps) {
    const {
      document,
      env = host,
      getActiveModule,
      getDocRuns,
      getDocTable,
      getDocLink,
      runClipboardCommand,
      withDocStyleUndo,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      saveActiveDocTabState,
      setFeedback,
      copyTextToClipboard,
    } = deps;

    const menuEl = () => document.getElementById(MENU_ID);
    const editorEl = () => document.getElementById("doc-editor");
    const isReadingMode = () => Boolean(document.getElementById("app")?.dataset?.docReading);
    const isHwpEmbed = () => document.getElementById("app")?.dataset?.hwpEmbed === "true";
    const isPagesFlavor = () => editorEl()?.dataset?.eoDocFlavor === "pages";
    const isDocRestricted = () => Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(editorEl()));

    function shortcutLabel(raw) {
      const format = host.__CONSORSOFFICE_RIBBON_CATALOG__?.formatPlatformShortcut;
      const modifier = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.guessClientPlatform?.().shortcutModifier || "Ctrl";
      return format ? format(raw, modifier) : raw;
    }

    function isNonEditableTarget(editor, target) {
      if (!editor) return true;
      if (editor.getAttribute?.("contenteditable") === "false" || editor.isContentEditable === false) return true;
      let cur = target?.nodeType === 1 ? target : target?.parentElement;
      if (cur?.classList?.contains?.("doc-inline-image")) cur = cur.parentElement;
      while (cur && cur !== editor) {
        if (cur.id === "hwp-manuscript-preview") return true;
        if (cur.getAttribute?.("contenteditable") === "false" || cur.isContentEditable === false) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    let ctx = null;
    let bound = false;

    const menuItems = (root = menuEl()) =>
      Array.from(root?.querySelectorAll(":scope > .md-item, :scope > .md-sub") || []).filter(
        (el) => !el.hidden && el.getAttribute("aria-disabled") !== "true",
      );
    const subItems = (sub) =>
      Array.from(sub?.querySelectorAll(".md-sub-panel .md-item") || []).filter(
        (el) => el.getAttribute("aria-disabled") !== "true",
      );

    function createRangeInNode(node) {
      if (!node) return null;
      if (typeof document.createRange === "function") {
        const range = document.createRange();
        const firstText = node.firstChild?.nodeType === 3 ? node.firstChild : null;
        if (firstText) {
          range.setStart(firstText, 0);
          range.setEnd(firstText, 0);
        } else {
          range.setStart(node, 0);
          range.setEnd(node, 0);
        }
        return range;
      }
      return {
        startContainer: node,
        startOffset: 0,
        endContainer: node,
        endOffset: 0,
        collapsed: true,
        cloneRange() { return this; },
        deleteContents() {},
      };
    }

    function setActiveRange(range) {
      if (!range) return;
      const sel = env.getSelection?.();
      if (sel) {
        sel.removeAllRanges?.();
        sel.addRange?.(range);
      }
      getDocRuns?.()?.setLastRange?.(range);
    }

    function restoreContextRange() {
      if (ctx?.range) setActiveRange(ctx.range);
    }

    function runWithUndo(mutateFn) {
      if (typeof withDocStyleUndo === "function") {
        withDocStyleUndo(mutateFn);
        return;
      }
      const pre = typeof captureWorkspaceSnapshot === "function" ? captureWorkspaceSnapshot(false) : null;
      mutateFn();
      saveActiveDocTabState?.();
      if (pre && typeof commitDeferredUndoSnapshot === "function") commitDeferredUndoSnapshot(pre);
    }

    // 텍스트 방향: the paragraph of the caret toggles left-to-right and right-to-left. Shared by the
    // context menu and the layout ribbon command (`doc.text-direction`).
    function toggleTextDirection(rangeOverride = null) {
      const root = editorEl();
      if (!root || isReadingMode()) return false;
      const sel = env.getSelection?.();
      const liveNode = sel?.anchorNode && (!root.contains || root.contains(sel.anchorNode)) ? sel.anchorNode : null;
      const node = rangeOverride?.startContainer || liveNode || ctx?.range?.startContainer || null;
      if (isNonEditableTarget(root, node)) return false;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, root)) return false;
      let block = node?.nodeType === 1 ? node : node?.parentElement;
      while (block && block !== root && !/^(P|H[1-6]|LI|TD|TH|BLOCKQUOTE|DIV)$/.test(block.tagName)) block = block.parentElement;
      if (!block || block === root) block = root.querySelector("p");
      if (!block) return false;
      runWithUndo(() => {
        if (block.getAttribute("dir") === "rtl") block.removeAttribute("dir");
        else block.setAttribute("dir", "rtl");
      });
      setFeedback?.("텍스트 방향");
      return true;
    }

    function close(refocus) {
      const menu = menuEl();
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      menu.classList.remove("eo-ctx-has-sub");
      for (const sub of menu.querySelectorAll(".md-sub")) {
        sub.classList.remove("open");
        delete sub.dataset.opening;
      }
      if (refocus) editorEl()?.focus?.();
    }

    function place(menu, x, y) {
      menu.style.maxHeight = "";
      menu.style.left = "0px";
      menu.style.top = "0px";
      const w = menu.offsetWidth || 200;
      const h = menu.offsetHeight || 220;
      const vw = host.innerWidth || document.documentElement?.clientWidth || 1024;
      const vh = host.innerHeight || document.documentElement?.clientHeight || 768;
      if (h > vh - MENU_MARGIN) menu.style.maxHeight = vh - MENU_MARGIN + "px";
      const height = Math.min(h, vh - MENU_MARGIN);
      menu.style.left = Math.max(0, Math.min(x, vw - w - MENU_MARGIN)) + "px";
      menu.style.top = Math.max(0, Math.min(y, vh - height - MENU_MARGIN)) + "px";
    }

    function refuseEditIfBlocked() {
      if (isReadingMode() || ctx?.nonEditable) return true;
      const editor = editorEl();
      const selNode = env.getSelection?.()?.anchorNode || null;
      if (isNonEditableTarget(editor, selNode)) return true;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, editor)) return true;
      return false;
    }

    function appendIcon(row, icon) {
      if (!icon) return;
      const slot = document.createElement("span");
      slot.className = "md-icon";
      slot.dataset.icon = icon;
      slot.setAttribute("aria-hidden", "true");
      row.appendChild(slot);
    }

    function appendShortcut(row, raw) {
      if (!raw) return;
      const span = document.createElement("span");
      span.className = "md-shortcut";
      span.textContent = shortcutLabel(raw);
      row.appendChild(span);
    }

    function makeItem(spec, editBlocked) {
      const row = document.createElement("div");
      row.className = "md-item";
      row.setAttribute("role", "menuitem");
      row.tabIndex = -1;
      if (spec.copilotAction) row.dataset.docCopilotAction = spec.copilotAction;
      const disabled = Boolean(spec.disabled) || (editBlocked && spec.edits !== false);
      if (disabled) row.setAttribute("aria-disabled", "true");
      appendIcon(row, spec.icon);
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = spec.label;
      row.appendChild(label);
      appendShortcut(row, spec.shortcut);
      row.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      row.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        if (row.getAttribute("aria-disabled") === "true") return;
        const saved = ctx;
        close(false);
        if (saved?.range) setActiveRange(saved.range);
        spec.run(saved);
      });
      return row;
    }

    function makeSubmenu(spec, editBlocked) {
      const sub = document.createElement("div");
      sub.className = "md-sub";
      sub.setAttribute("role", "menuitem");
      sub.setAttribute("aria-haspopup", "menu");
      sub.tabIndex = -1;
      const disabled = Boolean(spec.disabled) || (editBlocked && spec.edits !== false);
      if (disabled) sub.setAttribute("aria-disabled", "true");
      appendIcon(sub, spec.icon);
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = spec.label;
      const arrow = document.createElement("span");
      arrow.className = "md-arrow md-caret";
      arrow.dataset.icon = "chevron-right";
      const panel = document.createElement("div");
      panel.className = "md-sub-panel menu-dropdown md-submenu";
      panel.setAttribute("role", "menu");
      panel.setAttribute("aria-label", spec.label);
      for (const child of spec.items) {
        if (child.sep) {
          const sep = document.createElement("div");
          sep.className = "md-sep";
          sep.setAttribute("role", "separator");
          panel.appendChild(sep);
        } else {
          panel.appendChild(makeItem(child, editBlocked));
        }
      }
      sub.appendChild(label);
      sub.appendChild(arrow);
      sub.appendChild(panel);
      sub.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      sub.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        if (sub.getAttribute("aria-disabled") === "true") return;
        const opening = sub.dataset.opening !== "1";
        sub.dataset.opening = opening ? "1" : "0";
        sub.classList.toggle("open", opening);
      });
      return sub;
    }

    function wrapCommand(cmd) {
      if (refuseEditIfBlocked()) return;
      const docImg = ctx?.image;
      const imageApi = host.__CONSORSOFFICE_DOC_IMAGE_API__;
      if (docImg && imageApi?.selectImage) imageApi.selectImage(docImg);
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run(cmd, {
        editor: editorEl(),
        document,
        runs: getDocRuns?.(),
        module: "DOC",
      });
    }

    function dispatchCopilotContextAction(spec) {
      const detail = {
        module: "DOC",
        ...spec,
        handled: false,
      };
      deps.onCopilotAction?.(detail);
      const ev = typeof env.CustomEvent === "function"
        ? new env.CustomEvent("consorsoffice:copilot-context-action", { bubbles: true, cancelable: true, detail })
        : { type: "consorsoffice:copilot-context-action", detail, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      document.dispatchEvent?.(ev);
      if (detail.action === "inline" && !ev.defaultPrevented && !detail.handled && typeof host.__CONSORSOFFICE_COPILOT_UI__?.openInlineEdit === "function") {
        host.__CONSORSOFFICE_COPILOT_UI__.openInlineEdit();
      }
    }

    function buildCommonEntries() {
      const isMac = /Mac|iPhone|iPad|iPod/i.test(String(env.navigator?.platform || env.navigator?.userAgent || ""));
      const runPasteOption = (cmd) => {
        if (refuseEditIfBlocked()) return;
        const item = document.querySelector(`.studio-menubar .md-item[data-studio-menu-cmd="${cmd}"]`);
        if (item && item.getAttribute("aria-disabled") !== "true") item.click();
      };
      const openSymbol = () => {
        if (refuseEditIfBlocked()) return;
        const trigger = document.querySelector('#icon-toolbar [data-studio-cmd="mod-symbol"], [data-studio-cmd="mod-symbol"]');
        if (trigger && !trigger.disabled && trigger.getAttribute("aria-disabled") !== "true") trigger.click();
      };
      return [
        { label: "잘라내기", icon: "cut", shortcut: "Ctrl+X", edits: true, run: () => { if (!refuseEditIfBlocked()) runClipboardCommand?.("clip-cut", runWithUndo); } },
        { label: "복사하기", icon: "copy", shortcut: "Ctrl+C", edits: false, run: () => runClipboardCommand?.("clip-copy", runWithUndo) },
        { label: "붙여넣기", icon: "paste", shortcut: "Ctrl+V", edits: true, run: () => { if (!refuseEditIfBlocked()) runClipboardCommand?.("clip-paste", runWithUndo); } },
        {
          label: "붙여넣기 옵션", edits: true,
          sub: [
            { label: "원본 서식 유지", edits: true, run: () => runPasteOption("paste-keep-source") },
            { label: "서식 병합", edits: true, run: () => runPasteOption("paste-merge") },
            { label: "그림", edits: true, run: () => runPasteOption("paste-picture") },
            { label: "텍스트만 유지", edits: true, run: () => runPasteOption("paste-text-only") },
          ],
        },
        { sep: true },
        { label: "글꼴…", edits: true, run: () => { if (!refuseEditIfBlocked()) host.__CONSORSOFFICE_DOC_FONT_DIALOG__?.open(getDocRuns?.(), document); } },
        { label: "단락…", edits: true, run: () => { if (!refuseEditIfBlocked()) host.__CONSORSOFFICE_DOC_LINE_SPACING__?.openParagraphDialog(document, getDocRuns?.()); } },
        { sep: true },
        { label: "텍스트 방향…", icon: "text-direction", edits: true, run: () => toggleTextDirection() },
        { sep: true },
        { label: "기호 삽입…", icon: "symbols", edits: true, run: openSymbol },
        { sep: true },
        { label: "하이퍼링크", icon: "link", shortcut: "Ctrl+K", edits: true, run: () => { if (!refuseEditIfBlocked()) getDocLink?.()?.open?.(); } },
        { sep: true },
        { label: "새 메모…", icon: "new-note", edits: true, run: () => { if (!refuseEditIfBlocked()) host.__CONSORSOFFICE_DOC_NOTES_API__?.openNewCommentDialog?.(); } },
        { sep: true },
        {
          label: "자동 완성", icon: "autocomplete", edits: true,
          sub: [
            { label: "텍스트 예측", edits: true, run: () => { if (refuseEditIfBlocked()) return; document.getElementById("btn-copilot-ghost")?.click(); } },
            { sep: true },
            {
              label: "코파일럿 편집…",
              shortcut: isMac ? "⌥⌘K" : "Ctrl+Alt+K",
              edits: true,
              copilotAction: "inline",
              run: () => {
                if (refuseEditIfBlocked()) return;
                dispatchCopilotContextAction({ action: "inline" });
              },
            },
            {
              label: "다시 쓰기",
              edits: true,
              copilotAction: "rewrite",
              run: () => {
                if (refuseEditIfBlocked()) return;
                dispatchCopilotContextAction({ action: "recipe", command: "rewrite", label: "다시 쓰기", prompt: "선택한 내용을 다시 써 줘" });
              },
            },
            {
              label: "개조식 변환",
              edits: true,
              copilotAction: "official_outline",
              run: () => {
                if (refuseEditIfBlocked()) return;
                dispatchCopilotContextAction({
                  action: "recipe",
                  command: "official_outline",
                  label: "개조식 변환",
                  prompt: "선택한 내용을 공문서 개조식(□, ○, -, ·)으로 변환해 줘",
                });
              },
            },
            {
              label: "맞춤법 수정",
              edits: true,
              copilotAction: "fix_spelling",
              run: () => {
                if (refuseEditIfBlocked()) return;
                dispatchCopilotContextAction({ action: "recipe", command: "fix_spelling", label: "맞춤법 수정", prompt: "맞춤법을 고쳐 줘" });
              },
            },
            {
              label: "요약",
              edits: true,
              copilotAction: "summarize",
              run: () => {
                if (refuseEditIfBlocked()) return;
                dispatchCopilotContextAction({ action: "recipe", command: "summarize", label: "요약", prompt: "선택한 내용을 요약해 줘" });
              },
            },
          ],
        },
      ];
    }

    function buildTableEntries() {
      const tableApi = getDocTable?.();
      const sel = tableApi?.selectionAt?.();
      const canMerge = Boolean(sel && sel.from !== sel.to);
      const runTbl = (cmd) => {
        if (refuseEditIfBlocked()) return;
        restoreContextRange();
        tableApi?.run?.(cmd);
      };
      return [
        { label: "위에 행 삽입", edits: true, run: () => runTbl("table-row-above") },
        { label: "아래에 행 삽입", edits: true, run: () => runTbl("table-add-row") },
        { label: "왼쪽에 열 삽입", edits: true, run: () => runTbl("table-col-left") },
        { label: "오른쪽에 열 삽입", edits: true, run: () => runTbl("table-col-right") },
        { sep: true },
        { label: "행 삭제", edits: true, run: () => runTbl("table-row-delete") },
        { label: "열 삭제", edits: true, run: () => runTbl("table-col-delete") },
        { sep: true },
        { label: "셀 병합", edits: true, disabled: !canMerge, run: () => runTbl("table-merge") },
        { label: "셀 분할", edits: true, run: () => runTbl("table-split") },
      ];
    }

    function buildImageEntries(isPages, img) {
      const imageApi = host.__CONSORSOFFICE_DOC_IMAGE_API__;
      const openSize = (focusAlt) => {
        if (refuseEditIfBlocked()) return;
        imageApi?.openSizeDialog?.(img);
        if (focusAlt) document.getElementById("doc-image-alt")?.focus?.();
      };
      const items = [
        { label: "그림 서식/크기…", edits: true, run: () => openSize(false) },
        { label: "대체 텍스트…", edits: true, run: () => openSize(true) },
        {
          label: "텍스트 줄 바꿈",
          edits: true,
          sub: [
            { label: "줄 안", edits: true, run: () => wrapCommand("image-wrap-inline") },
            { label: "정사각형", edits: true, run: () => wrapCommand("image-wrap-square") },
            { label: "위/아래", edits: true, run: () => wrapCommand("image-wrap-top-bottom") },
            { label: "텍스트 뒤", edits: true, run: () => wrapCommand("image-wrap-behind") },
            { label: "텍스트 앞", edits: true, run: () => wrapCommand("image-wrap-front") },
          ],
        },
        { label: "자르기", edits: true, run: () => wrapCommand("image-crop") },
      ];
      if (isPages) {
        items.push(
          { label: "마스크 편집", edits: true, run: () => wrapCommand("image-mask-edit") },
          { label: "원본 크기", edits: true, run: () => wrapCommand("image-original-size") },
        );
      }
      items.push(
        { sep: true },
        { label: "삭제", edits: true, run: () => { if (!refuseEditIfBlocked()) imageApi?.deleteImage?.(img); } },
      );
      return items;
    }

    function buildCitationEntries(citation) {
      const env = () => ({ document, editor: editorEl(), module: "DOC", runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? getDocRuns?.() });
      const guard = () => {
        if (isReadingMode() || isDocRestricted()) return true;
        return Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, editorEl()));
      };
      return [
        {
          label: "인용 편집…",
          edits: false,
          disabled: isDocRestricted(),
          run: () => {
            if (guard()) return;
            host.__CONSORSOFFICE_DOC_CITE_UI__?.openEdit?.(citation, env());
          },
        },
        {
          label: "원본 편집…",
          edits: false,
          disabled: isDocRestricted(),
          run: () => {
            if (guard()) return;
            host.__CONSORSOFFICE_DOC_CITE_UI__?.openSourceEdit?.(citation, env());
          },
        },
        {
          label: "인용을 정적 텍스트로 변환",
          edits: false,
          disabled: isDocRestricted(),
          run: () => {
            if (guard()) return;
            host.__CONSORSOFFICE_DOC_CITE__?.convertToStaticText?.(env(), citation);
          },
        },
        {
          label: "인용 및 참고 문헌 업데이트",
          edits: false,
          disabled: isDocRestricted(),
          run: () => {
            if (guard()) return;
            const e = env();
            e.runs?.withUndo?.(() => {
              const r = host.__CONSORSOFFICE_DOC_CITE__?.refresh?.(e.editor);
              return { changed: Boolean(r?.changed) };
            });
          },
        },
      ];
    }

    function buildLinkEntries(link) {
      const linkApi = host.__CONSORSOFFICE_DOC_LINK__;
      const rawHref = link.getAttribute?.("href") || "";
      const safeTarget = linkApi?.normalizeTarget?.(rawHref) || null;
      const internal = Boolean(safeTarget?.startsWith("#"));
      return [
        {
          label: "하이퍼링크 편집…",
          edits: true,
          run: () => {
            if (refuseEditIfBlocked()) return;
            setActiveRange(createRangeInNode(link));
            getDocLink?.()?.open?.();
          },
        },
        {
          label: "하이퍼링크 제거",
          edits: true,
          run: () => {
            const root = editorEl();
            if (!root || refuseEditIfBlocked()) return;
            getDocRuns?.()?.withUndo?.(() => linkApi.removeLink(root, link));
            setFeedback?.("하이퍼링크 제거 완료");
          },
        },
        {
          label: "링크 열기",
          edits: false,
          disabled: !safeTarget,
          run: () => {
            if (!safeTarget) return setFeedback?.("허용되지 않는 주소");
            if (internal) {
              const root = editorEl();
              if (!root || !linkApi.followAnchor(root, safeTarget)) return setFeedback?.("연결 대상 없음");
              setFeedback?.("링크 열기: " + safeTarget);
              return;
            }
            const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
            if (bridge?.isAvailable?.()) {
              Promise.resolve(bridge.openLink(safeTarget))
                .then(() => setFeedback?.("링크 열기: " + safeTarget))
                .catch((err) => setFeedback?.("웹 주소를 열지 못했습니다: " + (err?.message || String(err))));
              return;
            }
            host.open?.(safeTarget, "_blank", "noopener,noreferrer");
            setFeedback?.("링크 열기: " + safeTarget);
          },
        },
        {
          label: "링크 주소 복사",
          edits: false,
          disabled: !safeTarget,
          run: () => {
            if (!safeTarget) return setFeedback?.("허용되지 않는 주소");
            if (typeof copyTextToClipboard === "function") void Promise.resolve(copyTextToClipboard(safeTarget)).catch(() => {});
            else if (host.navigator?.clipboard?.writeText) void Promise.resolve(host.navigator.clipboard.writeText(safeTarget)).catch(() => {});
            setFeedback?.("링크 주소 복사 완료");
          },
        },
      ];
    }

    function buildMenuEntries() {
      const isPages = isPagesFlavor();
      const readOnly = isReadingMode() || Boolean(ctx?.nonEditable);
      if (isReadingMode()) return buildCommonEntries(isPages);
      if (ctx?.citation) return [...buildCitationEntries(ctx.citation), { sep: true }, ...buildCommonEntries(isPages)];
      if (readOnly) return buildCommonEntries(isPages);
      if (ctx?.image) return buildImageEntries(isPages, ctx.image);
      if (ctx?.link) return [...buildLinkEntries(ctx.link, isPages), { sep: true }, ...buildCommonEntries(isPages)];
      if (ctx?.cell) return [...buildTableEntries(isPages), { sep: true }, ...buildCommonEntries(isPages)];
      return buildCommonEntries(isPages);
    }

    function renderMenu() {
      const menu = menuEl();
      if (!menu) return false;
      const editBlocked = isReadingMode() || isDocRestricted() || Boolean(ctx?.nonEditable);
      const entries = buildMenuEntries();
      const nodes = [];
      let hasSub = false;
      for (const entry of entries) {
        if (entry.sep) {
          if (nodes.length > 0 && !nodes.at(-1).classList?.contains?.("md-sep")) {
            const sep = document.createElement("div");
            sep.className = "md-sep";
            nodes.push(sep);
          }
          continue;
        }
        if (entry.sub) {
          hasSub = true;
          nodes.push(makeSubmenu({ label: entry.label, icon: entry.icon, edits: entry.edits, items: entry.sub }, editBlocked));
        } else {
          nodes.push(makeItem(entry, editBlocked));
        }
      }
      if (nodes.at(-1)?.classList?.contains?.("md-sep")) nodes.pop();
      menu.replaceChildren(...nodes);
      menu.classList.toggle("eo-ctx-has-sub", hasSub);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, menu);
      return true;
    }

    function resolveContextRange(editor, target, cell, link) {
      const runs = getDocRuns?.();
      const sel = env.getSelection?.();
      const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const validLive = liveRange && editor.contains(liveRange.startContainer);
      if (cell) {
        const tbl = cell.closest("table");
        if (validLive && tbl && tbl.contains(liveRange.startContainer)) {
          const endTbl = liveRange.endContainer?.closest?.("table");
          if (endTbl === tbl) return liveRange.cloneRange ? liveRange.cloneRange() : liveRange;
        }
        const r = createRangeInNode(cell);
        setActiveRange(r);
        return r;
      }
      if (link) {
        if (validLive && link.contains(liveRange.startContainer)) return liveRange.cloneRange ? liveRange.cloneRange() : liveRange;
        const r = createRangeInNode(link);
        setActiveRange(r);
        return r;
      }
      if (validLive) return liveRange.cloneRange ? liveRange.cloneRange() : liveRange;
      const last = runs?.getLastRange?.();
      if (last && editor.contains(last.startContainer)) return last;
      const anchor = target && editor.contains(target) && target !== editor ? target : editor.querySelector("p") || editor;
      const r = createRangeInNode(anchor);
      if (r) setActiveRange(r);
      return r;
    }

    function onContextMenu(ev) {
      if (getActiveModule?.() !== "DOC" || isHwpEmbed()) return false;
      const editor = editorEl();
      const target = ev?.target;
      if (!editor || !target || !editor.contains(target)) return false;
      if (host.__CONSORSOFFICE_DOCKED_PANELS__?.hasForegroundModal?.(document)) return false;

      const nonEditable = isNonEditableTarget(editor, target);
      const img = !nonEditable ? target.closest?.("img.doc-inline-image") : null;
      const imageNode = img && editor.contains(img) ? img : null;
      const anchor = !nonEditable && !imageNode ? target.closest?.("a[data-eo-link][href]") : null;
      const linkNode = anchor && editor.contains(anchor) ? anchor : null;
      const td = !nonEditable && !imageNode ? target.closest?.("td, th") : null;
      const cellNode = td && editor.contains(td) && td.closest?.("table") ? td : null;
      const cite = target.closest?.('.eo-field-code[data-eo-field-code^="CITATION"]');
      const citationNode = cite && editor.contains(cite) ? cite : null;

      ev.preventDefault?.();
      ev.stopPropagation?.();
      host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);

      if (imageNode) host.__CONSORSOFFICE_DOC_IMAGE_API__?.selectImage?.(imageNode);
      let range = null;
      if (nonEditable) {
        const sel = env.getSelection?.();
        const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        if (liveRange && editor.contains(liveRange.startContainer)) {
          range = liveRange.cloneRange ? liveRange.cloneRange() : liveRange;
        }
      } else {
        range = resolveContextRange(editor, target, cellNode, linkNode);
      }
      ctx = { image: imageNode, link: linkNode, cell: cellNode, citation: citationNode, range, nonEditable };
      if (!renderMenu()) return false;
      const menu = menuEl();
      menu.hidden = false;
      place(menu, ev.clientX || 0, ev.clientY || 0);
      menuItems(menu)[0]?.focus?.();
      return true;
    }

    function onMenuKeydown(ev) {
      const menu = menuEl();
      if (!menu || menu.hidden) return;
      const inSub = document.activeElement?.closest?.(".md-sub");
      if (inSub && document.activeElement !== inSub && menu.contains(inSub)) {
        const sItems = subItems(inSub);
        const idx = sItems.indexOf(document.activeElement);
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault();
          const step = ev.key === "ArrowDown" ? 1 : -1;
          sItems[(idx + step + sItems.length) % sItems.length]?.focus?.();
        } else if (ev.key === "ArrowLeft" || ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation?.();
          inSub.classList.remove("open");
          delete inSub.dataset.opening;
          inSub.focus?.();
        } else if (ev.key === "Tab") {
          ev.preventDefault();
          close(true);
        } else if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          document.activeElement?.click?.();
        }
        return;
      }
      const items = menuItems(menu);
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement);
      const cur = document.activeElement;
      if (cur?.classList?.contains("md-sub") && (ev.key === "ArrowRight" || ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        cur.classList.add("open");
        cur.dataset.opening = "1";
        subItems(cur)[0]?.focus?.();
        return;
      }
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const step = ev.key === "ArrowDown" ? 1 : -1;
        items[(idx + step + items.length) % items.length]?.focus?.();
      } else if (ev.key === "Home") {
        ev.preventDefault();
        items[0]?.focus?.();
      } else if (ev.key === "End") {
        ev.preventDefault();
        items.at(-1)?.focus?.();
      } else if (ev.key === "Escape" || ev.key === "Tab") {
        ev.preventDefault();
        close(true);
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        cur?.click?.();
      }
    }

    function bind() {
      if (bound) return;
      bound = true;
      const editor = editorEl();
      const menu = menuEl();
      editor?.addEventListener("contextmenu", onContextMenu);
      menu?.addEventListener("keydown", onMenuKeydown);
      document.addEventListener("mousedown", (ev) => {
        if (!menu || menu.hidden) return;
        if (!menu.contains(ev.target)) close(false);
      });
      document.addEventListener("click", (ev) => {
        if (!menu || menu.hidden) return;
        if (!menu.contains(ev.target)) close(false);
      });
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(() => close(false));
    }

    return { bind, close, onContextMenu, toggleTextDirection };
  }

  host.__CONSORSOFFICE_CREATE_DOC_CONTEXT_MENU__ = createDocContextMenu;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
