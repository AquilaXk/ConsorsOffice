// Document hyperlink editor: add, update, and remove `<a data-eo-link href>` elements around W3C
// DOM ranges while preserving inline run formatting (`doc-runs.js`), failing closed on disallowed
// URI schemes (`javascript:`, `file:`, `data:`) or cross-paragraph selections (#doc-link-dialog).
(function (host) {
  "use strict";

  const LINK_DATA_KEY = "eoLink";
  // Addresses are plain web or mail targets (fail-closed): `javascript:`, `file:`, `data:` and the rest are refused.
  const ALLOWED_SCHEMES = ["http", "https", "mailto"];
  const MAX_URL_CHARS = 2048;
  const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
  const WEB_TARGET_RE = /^https?:\/\/[^\s/?#]+/i;
  const MAIL_TARGET_RE = /^mailto:[^\s?]+/i;
  // Whitespace (including Unicode spaces) and control characters (C0, DEL, C1) anywhere in an address.
  const UNSAFE_CHARS_RE = /[\s\u0000-\u001f\u007f-\u009f]/;
  const MSG_BAD_URL = "허용되지 않는 주소";
  const MSG_ONE_PARAGRAPH = "한 문단 안에서 선택";
  const MSG_OVERLAP = "다른 링크와 겹침";
  const MSG_NO_POSITION = "삽입 위치 없음";
  const MSG_NO_LOCATION = "선택한 위치 없음";
  const ANCHOR_RE = /^#[\p{Alphabetic}_][\p{Alphabetic}\p{N}_-]{0,63}$/u;
  const TOC_ANCHOR_RE = /^_Toc([1-9]\d{0,9})$/;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // The engine counts address characters as Unicode scalar values, not UTF-16 code units; stop at the bound.
  function overMaxChars(text) {
    let count = 0;
    for (let i = 0; i < text.length; i += text.codePointAt(i) > 0xffff ? 2 : 1) {
      count += 1;
      if (count > MAX_URL_CHARS) return true;
    }
    return false;
  }

  // The address as it is stored, or null when the policy refuses it.
  function normalizeUrl(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (text === "" || overMaxChars(text) || UNSAFE_CHARS_RE.test(text)) return null;
    const scheme = SCHEME_RE.exec(text)?.[1].toLowerCase();
    if (!ALLOWED_SCHEMES.includes(scheme)) return null;
    return (scheme === "mailto" ? MAIL_TARGET_RE : WEB_TARGET_RE).test(text) ? text : null;
  }

  // A place inside the open document (`#bookmark` or `#heading-id`); `_Toc` names are only the canonical TOC bookmarks.
  function normalizeAnchor(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!ANCHOR_RE.test(text)) return null;
    const name = text.slice(1);
    if (name.slice(0, 4).toLowerCase() === "_toc") {
      const match = TOC_ANCHOR_RE.exec(name);
      const number = match ? Number(match[1]) : 0;
      return number >= 1 && number <= 4294967295 ? text : null;
    }
    return text;
  }

  // A web or mail address, or an internal document anchor; null when the policy refuses it.
  function normalizeTarget(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    return text.startsWith("#") ? normalizeAnchor(text) : normalizeUrl(text);
  }

  // A mail address from the 전자 메일 field, with `mailto:` added when the user typed only the address.
  function normalizeEmail(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (text === "" || overMaxChars(text) || UNSAFE_CHARS_RE.test(text)) return null;
    const candidate = /^mailto:/i.test(text) ? text : EMAIL_RE.test(text) ? "mailto:" + text : text;
    const url = normalizeUrl(candidate);
    return url && /^mailto:/i.test(url) ? url : null;
  }

  // Moves the caret to the heading id or bookmark marker an internal `#anchor` link names; false when it is gone.
  function followAnchor(root, raw) {
    const target = normalizeAnchor(raw);
    if (!target || !root) return false;
    const name = target.slice(1);
    const idTarget = Array.from(root.querySelectorAll("[id]")).find((el) => el.id === name) || null;
    const bookmark = idTarget
      ? null
      : Array.from(root.querySelectorAll("[data-eo-bookmark-start]")).find((el) => el.dataset.eoBookmarkStart === name) || null;
    const node = idTarget || bookmark;
    if (!node) return false;
    node.scrollIntoView?.({ block: "center" });
    try {
      const doc = node.ownerDocument;
      const sel = doc?.defaultView?.getSelection?.() || host.getSelection?.();
      const range = doc?.createRange?.();
      if (sel && range) {
        if (bookmark) range.setStartAfter(bookmark);
        else range.setStart(node, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // The target still scrolls into view above.
    }
    return true;
  }

  const isLink = (node) => node?.nodeType === 1 && String(node.tagName || "").toUpperCase() === "A" && Boolean(node.dataset?.[LINK_DATA_KEY]);

  // The link that holds `node`, inside `root`.
  function linkAt(root, node) {
    for (let cur = node; cur && cur !== root; cur = cur.parentNode) if (isLink(cur)) return cur;
    return null;
  }

  function createLink(document, url) {
    const a = document.createElement("a");
    a.setAttribute("href", url);
    a.dataset[LINK_DATA_KEY] = "1";
    return a;
  }

  function textNodesOf(el, out = []) {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) out.push(child);
      else if (child.nodeType === 1) textNodesOf(child, out);
    }
    return out;
  }

  // Splits every inline ancestor of `node` below `container` so that `node` sits alone in a copy of each
  // (the copies keep the run formatting); returns the outermost one, a direct child of the container.
  function isolateInline(node, container) {
    let cur = node;
    while (cur.parentElement && cur.parentElement !== container) {
      const parent = cur.parentElement;
      const siblings = Array.from(parent.childNodes);
      const at = siblings.indexOf(cur);
      const split = (nodes, place) => {
        if (nodes.length === 0) return;
        const copy = parent.cloneNode(false);
        nodes.forEach((n) => copy.appendChild(n));
        parent.parentElement.insertBefore(copy, place);
      };
      split(siblings.slice(0, at), parent);
      split(siblings.slice(at + 1), parent.nextSibling ?? null);
      cur = parent;
    }
    return cur;
  }

  // The link shows `label`: the first text node keeps its run, the rest of the content goes.
  function relabel(a, label) {
    const [first] = textNodesOf(a);
    if (!first) {
      a.appendChild(a.ownerDocument.createTextNode(label));
      return;
    }
    first.data = label;
    let keep = first;
    while (keep.parentElement !== a) keep = keep.parentElement;
    Array.from(a.childNodes).filter((n) => n !== keep).forEach((n) => n.remove());
    if (keep !== first) textNodesOf(keep).filter((t) => t !== first).forEach((t) => t.remove());
  }

  function wrapRange(root, range, a) {
    if (linkAt(root, range.startContainer) || linkAt(root, range.endContainer)) return { error: MSG_OVERLAP };
    const isolated = host.__CONSORSOFFICE_DOC_RUNS__.isolateRangeText(root, range);
    if (!isolated) return { error: MSG_ONE_PARAGRAPH };
    if (isolated.texts.some((t) => linkAt(root, t))) return { error: MSG_OVERLAP };
    const tops = isolated.texts.map((t) => isolateInline(t, isolated.container));
    const last = tops[tops.length - 1];
    let node = tops[0];
    node.before(a);
    for (;;) {
      const next = node.nextSibling ?? null;
      a.appendChild(node);
      if (node === last) break;
      node = next;
    }
    return {};
  }

  // A new link at a caret holds only its text.
  function insertAtCaret(range, a, label) {
    a.appendChild(a.ownerDocument.createTextNode(label));
    const { startContainer: node, startOffset: offset } = range;
    if (node.nodeType === 3) {
      const tail = offset > 0 && offset < node.data.length ? node.splitText(offset) : null;
      const parent = node.parentNode;
      parent.insertBefore(a, tail ?? (offset <= 0 ? node : node.nextSibling ?? null));
    } else {
      node.insertBefore(a, node.childNodes[offset] ?? null);
    }
  }

  // Wraps the selected range or inserts a link at a collapsed caret (`{ changed, link }` or `{ changed: false, error }`).
  function addLink(root, range, address, label = "") {
    const url = normalizeTarget(address);
    if (!url) return { changed: false, error: MSG_BAD_URL };
    const a = createLink(root.ownerDocument, url);
    if (range.collapsed) {
      if (linkAt(root, range.startContainer)) return { changed: false, error: MSG_OVERLAP };
      insertAtCaret(range, a, label || url);
      return { changed: true, link: a };
    }
    const wrapped = wrapRange(root, range, a);
    if (wrapped.error) return { changed: false, error: wrapped.error };
    if (label !== "" && label !== a.textContent) relabel(a, label);
    return { changed: true, link: a };
  }

  // Updates an existing link href and optional label while retaining its first text run styling.
  function updateLink(root, a, address, label = "") {
    const url = normalizeTarget(address);
    if (!url) return { changed: false, error: MSG_BAD_URL };
    a.setAttribute("href", url);
    if (label !== "" && label !== a.textContent) relabel(a, label);
    return { changed: true, link: a };
  }

  // Unwraps a hyperlink element while keeping its formatted child runs intact.
  function removeLink(root, a) {
    const parent = a.parentNode;
    while (a.firstChild) parent.insertBefore(a.firstChild, a);
    a.remove();
    host.__CONSORSOFFICE_DOC_RUNS__.normalizeContainer(host.__CONSORSOFFICE_DOC_RUNS__.containerOf(parent, root));
    return { changed: true };
  }

  // ---- dialog ---------------------------------------------------------------------------------

  function createDocLink(deps) {
    const { document, env, getRange, withUndo, setFeedback, getActiveModule, onSlideLink } = deps;
    const byId = (id) => document.getElementById(id);
    let target = null; // { mode, root, range, link, elementId } of the open dialog
    const state = { tab: "web", current: "" };
    const ui = () => ({
      dialog: byId("doc-link-dialog"),
      title: byId("doc-link-dialog-title"),
      webLabel: byId("doc-link-label"),
      webAddress: byId("doc-link-address"),
      currentLabel: byId("doc-link-current-label"),
      currentList: byId("doc-link-current-list"),
      emailLabel: byId("doc-link-email-label"),
      emailAddress: byId("doc-link-email-address"),
      status: byId("doc-link-status"),
      remove: byId("btn-doc-link-remove"),
      apply: byId("btn-doc-link-apply"),
    });

    function selectedText(range) {
      if (range.collapsed) return "";
      const sameText = range.startContainer === range.endContainer && range.startContainer.nodeType === 3;
      if (sameText) return range.startContainer.data.slice(range.startOffset, range.endOffset);
      return String(env.getSelection?.()?.toString() ?? "");
    }

    const labelInputs = () => {
      const els = ui();
      return [els.webLabel, els.currentLabel, els.emailLabel].filter(Boolean);
    };
    const activeLabel = () => {
      const els = ui();
      return state.tab === "current" ? els.currentLabel : state.tab === "email" ? els.emailLabel : els.webLabel;
    };
    function syncLabels(source) {
      const value = source?.value ?? "";
      for (const el of labelInputs()) if (el !== source) el.value = value;
    }

    function showTab(tab) {
      state.tab = tab === "current" || tab === "email" ? tab : "web";
      const dlg = ui().dialog;
      if (!dlg) return;
      for (const button of dlg.querySelectorAll("[data-doc-link-tab]")) {
        const on = button.dataset.docLinkTab === state.tab;
        button.classList.toggle("active", on);
        button.setAttribute("aria-selected", String(on));
        button.tabIndex = on ? 0 : -1;
      }
      for (const pane of dlg.querySelectorAll("[data-doc-link-pane]")) pane.hidden = pane.dataset.docLinkPane !== state.tab;
    }

    function syncDialogFlavor(isPages, hasLink) {
      const els = ui();
      const addressLabelEl = document.querySelector('#doc-link-dialog label[for="doc-link-address"]');
      const labelEl = document.querySelector('#doc-link-dialog label[for="doc-link-label"]');
      if (els.title) els.title.textContent = isPages ? (hasLink ? "링크 편집" : "링크 추가") : (hasLink ? "하이퍼링크 편집" : "하이퍼링크 삽입");
      if (addressLabelEl) addressLabelEl.textContent = isPages ? "링크" : "웹 주소 및 파일 위치(E)";
      if (labelEl) labelEl.textContent = isPages ? "표시" : "표시할 텍스트(T)";
      if (els.remove) els.remove.textContent = isPages ? "제거" : "링크 제거";
    }

    function fillCurrentList(root) {
      const list = ui().currentList;
      if (!list || !root) return;
      const entries = [];
      const fields = host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
      const bookmarks = fields?.visibleBookmarks?.(root) || [];
      for (const bookmark of bookmarks) entries.push({ target: "#" + bookmark.name, label: bookmark.name });
      const usedIds = new Set(Array.from(root.querySelectorAll("[id]"), (el) => el.id));
      let generated = 0;
      for (const heading of Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
        if (heading.closest?.("nav, [data-eo-notes], [data-eo-comments]")) continue;
        const text = String(heading.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        let id = String(heading.id || "").trim();
        if (!normalizeAnchor("#" + id)) {
          do {
            generated += 1;
            id = "eo-link-" + generated;
          } while (usedIds.has(id));
          heading.id = id;
          usedIds.add(id);
        }
        entries.push({ target: "#" + id, label: text.slice(0, 120) });
      }
      list.replaceChildren(
        ...entries.map((entry) => {
          const li = document.createElement("li");
          li.textContent = entry.label;
          li.dataset.docLinkTarget = entry.target;
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", entry.target === state.current ? "true" : "false");
          return li;
        })
      );
    }

    function pickCurrent(li) {
      if (!li) return;
      state.current = li.dataset.docLinkTarget || "";
      for (const item of ui().currentList.querySelectorAll("li")) item.setAttribute("aria-selected", item === li ? "true" : "false");
      const label = activeLabel();
      if (label && !String(label.value || "").trim()) label.value = li.textContent || "";
    }

    function open() {
      const els = ui();
      if (!els.dialog) return false;
      if (getActiveModule?.() === "SLIDE") {
        syncDialogFlavor(false, false);
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        const selEl = canvas?.getSelectedElement?.();
        const isTextEl = Boolean(selEl && (selEl.kind === "textbox" || selEl.kind === "shape"));
        target = { mode: "slide", elementId: isTextEl ? selEl.id : null, slide: canvas?.currentSlide?.() ?? null };
        state.current = "";
        showTab("web");
        for (const label of labelInputs()) label.value = isTextEl ? String(selEl.text || "") : "";
        els.webAddress.value = "";
        els.emailAddress.value = "";
        els.status.textContent = "";
        els.remove.hidden = true;
        els.dialog.showModal();
        els.webAddress.focus();
        return true;
      }
      const root = byId("doc-editor");
      const range = getRange();
      if (!root || !range) {
        setFeedback?.(MSG_NO_POSITION);
        return false;
      }
      const link = linkAt(root, range.startContainer) || (range.collapsed ? null : linkAt(root, range.endContainer));
      const isPages = root.dataset?.eoDocFlavor === "pages";
      syncDialogFlavor(isPages, Boolean(link));
      target = { mode: "doc", root, range, link };
      const initialLabel = link ? link.textContent : selectedText(range);
      const href = link ? String(link.getAttribute("href") || "") : "";
      const anchor = href.startsWith("#") ? normalizeAnchor(href) : null;
      const isMail = /^mailto:/i.test(href);
      state.current = anchor || "";
      for (const label of labelInputs()) label.value = initialLabel;
      els.webAddress.value = href && !anchor && !isMail ? href : "";
      els.emailAddress.value = isMail ? href.slice(7) : "";
      fillCurrentList(root);
      if (anchor) {
        const chosen = Array.from(els.currentList.querySelectorAll("li")).find((li) => li.dataset.docLinkTarget === anchor);
        if (chosen) pickCurrent(chosen);
      }
      els.status.textContent = "";
      els.remove.hidden = !link;
      showTab(anchor ? "current" : isMail ? "email" : "web");
      els.dialog.showModal();
      (state.tab === "email" ? els.emailAddress : state.tab === "current" ? els.currentLabel : els.webAddress)?.focus?.();
      return true;
    }

    function run(exec) {
      const result = withUndo(exec);
      if (result.error) {
        ui().status.textContent = result.error;
        return;
      }
      const root = target?.root;
      target = null;
      ui().dialog.close();
      root?.focus?.();
    }

    function apply() {
      if (!target) return;
      const els = ui();
      const text = String(activeLabel()?.value ?? "").trim();
      if (target.mode === "slide") {
        const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
        if (!canvas || (target.slide && canvas.currentSlide?.() !== target.slide)) {
          els.status.textContent = MSG_NO_LOCATION;
          return;
        }
        if (target.elementId && !canvas.getElements?.().some((e) => e.id === target.elementId)) {
          els.status.textContent = MSG_NO_LOCATION;
          return;
        }
        let url = "";
        if (state.tab === "current") {
          els.status.textContent = MSG_NO_LOCATION;
          return;
        }
        if (state.tab === "email") url = normalizeEmail(els.emailAddress.value) || "";
        else url = normalizeUrl(els.webAddress.value) || "";
        if (!url) {
          els.status.textContent = MSG_BAD_URL;
          return;
        }
        const elementId = target.elementId;
        target = null;
        els.dialog.close();
        onSlideLink?.(url, text, elementId);
        return;
      }
      let address = "";
      if (state.tab === "web") {
        address = normalizeUrl(els.webAddress.value) || "";
        if (!address) {
          els.status.textContent = MSG_BAD_URL;
          return;
        }
      } else if (state.tab === "email") {
        address = normalizeEmail(els.emailAddress.value) || "";
        if (!address) {
          els.status.textContent = MSG_BAD_URL;
          return;
        }
      } else {
        const picked = state.current || els.currentList.querySelector('li[aria-selected="true"]')?.dataset?.docLinkTarget || "";
        address = normalizeAnchor(picked) || "";
        if (!address) {
          els.status.textContent = MSG_NO_LOCATION;
          return;
        }
      }
      const { root, range, link } = target;
      if (!root || !range || !root.contains?.(range.startContainer) || !root.contains?.(range.endContainer) || (link && !root.contains(link))) {
        els.status.textContent = MSG_NO_LOCATION;
        return;
      }
      run(() => (link ? updateLink(root, link, address, text) : addLink(root, range, address, text)));
    }

    function bind() {
      const bindDialog = () => {
        const els = ui();
        if (!els.dialog) return;
        els.apply.addEventListener("click", apply);
        els.remove.addEventListener("click", () => {
          if (!target || target.mode !== "doc" || !target.link) return;
          if (!target.root || !target.root.contains?.(target.link)) {
            els.status.textContent = MSG_NO_LOCATION;
            return;
          }
          run(() => removeLink(target.root, target.link));
        });
        for (const button of els.dialog.querySelectorAll("[data-doc-link-tab]")) {
          button.addEventListener("click", () => {
            els.status.textContent = "";
            showTab(button.dataset.docLinkTab || "web");
          });
        }
        for (const label of labelInputs()) label.addEventListener("input", () => syncLabels(label));
        els.currentList?.addEventListener("click", (ev) => pickCurrent(ev.target?.closest?.("li")));
        for (const el of [els.webAddress, els.webLabel, els.currentLabel, els.emailAddress, els.emailLabel]) {
          el?.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter") return;
            ev.preventDefault?.();
            apply();
          });
        }
        byId("btn-doc-link-web-search")?.addEventListener("click", () => {
          if (els.webAddress && !els.webAddress.value.trim()) els.webAddress.value = "https://";
          els.webAddress?.focus?.();
        });
        byId("btn-doc-link-file-search")?.addEventListener("click", () => {
          const picker = document.createElement("input");
          picker.type = "file";
          picker.hidden = true;
          picker.addEventListener("change", () => {
            const file = picker.files?.[0];
            if (file && els.webAddress) {
              els.webAddress.value = "file:///" + file.name;
              els.status.textContent = MSG_BAD_URL;
              els.webAddress.focus?.();
            }
            picker.remove();
          });
          document.body.appendChild(picker);
          picker.click();
        });
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("doc-link-dialog", bindDialog, document);
      else bindDialog();
    }

    return { bind, open };
  }

  host.__CONSORSOFFICE_DOC_LINK__ = { ALLOWED_SCHEMES, MAX_URL_CHARS, normalizeUrl, normalizeAnchor, normalizeTarget, normalizeEmail, followAnchor, linkAt, addLink, updateLink, removeLink };
  host.__CONSORSOFFICE_CREATE_DOC_LINK__ = createDocLink;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
