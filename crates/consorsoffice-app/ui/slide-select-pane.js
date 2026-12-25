(function (host) {
  "use strict";

  // 홈 > 그리기 > 정렬 > 선택 창 of the slide editor (PD-445): the objects of the slide in front-to-back order, each with a
  // show/hide switch (the eye), a name that can be changed and a place in the order that can be dragged. A hidden object is in
  // the slide but not drawn on the stage, in the show, in a thumbnail, in print or in the PDF. The name is `p:cNvPr@name` and the
  // switch `p:cNvPr@hidden` in PPTX, `draw:name` and `draw:display="none"` in ODP.
  // Reuse (구현 원칙 3단계): (1) no library; (2) the dialog, the list and the in-place name field are the shell's (the animation pane's
  // `dialog-list`, the sheet tab's `sheet-tab-edit` field and its Enter/Esc handling), the order is the canvas's own array and its
  // undo step (`mutateWithUndo`), the drag follows the thumbnail list's; (3) the visibility icons (`eye`, `eye-off`) come from `ui/icons.js`.
  const DIALOG = "slide-select-dialog";
  const KIND_LABELS = Object.freeze({ textbox: "텍스트 상자", shape: "도형", image: "그림", table: "표", chart: "차트" });
  const AUTO_ID = /^el-(\d+)$/;
  const MIME = "text/plain";

  // The name the pane shows: the one the object was given, else its kind and number (`텍스트 상자 3`) or the id a file named it by.
  function displayName(el) {
    if (el.name) return el.name;
    const auto = AUTO_ID.exec(el.id);
    return auto ? (KIND_LABELS[el.kind] || "개체") + " " + auto[1] : el.id;
  }

  // The front-to-back list of `els`: the last element of the slide is the front one and comes first.
  const frontFirst = (els) => [...els].reverse();

  // The back-to-front `order` with `id` put next to `targetId`: behind it when `behind` is true, else in front of it. Null when the
  // order does not change.
  function reorder(order, id, targetId, behind) {
    const from = order.indexOf(id);
    const to = order.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return null;
    const next = order.filter((x) => x !== id);
    next.splice(next.indexOf(targetId) + (behind ? 0 : 1), 0, id);
    return next.every((x, i) => x === order[i]) ? null : next;
  }

  function createSlideSelectPane(deps, canvas) {
    const { document } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const icons = host.__CONSORSOFFICE_ICONS__;
    const $ = (id) => document.getElementById(id);
    const groupApi = () => host.__CONSORSOFFICE_SLIDE_GROUP__;
    let dragId = null;
    let editing = false;
    let selectedGroupId = null;
    let lastSlide = null;
    const collapsedGroups = new Set();

    const say = (msg) => kit.note("slide-select-status", msg);
    const slide = () => canvas.currentSlide?.();
    const els = () => canvas.getElements();
    const byId = (id) => els().find((e) => e.id === id);
    const groupsOf = () => (Array.isArray(slide()?.groups) ? slide().groups : []);
    const groupById = (gid) => groupsOf().find((g) => g.id === gid) || null;
    const groupLabel = (g) => groupApi()?.groupDisplayName?.(g) || g?.name || g?.id || "그룹";

    function groupRow(g, depth) {
      const li = document.createElement("li");
      li.dataset.groupId = g.id;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(selectedGroupId === g.id));
      li.className = "slide-select-row slide-select-group" + (g.hidden ? " is-hidden" : "");
      if (depth > 0) li.dataset.depth = String(depth);
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "slide-select-fold";
      toggleBtn.dataset.groupFold = g.id;
      const collapsed = collapsedGroups.has(g.id);
      toggleBtn.setAttribute("aria-expanded", String(!collapsed));
      toggleBtn.setAttribute("aria-label", groupLabel(g) + (collapsed ? " 펼치기" : " 접기"));
      icons?.setIcon(document, toggleBtn, collapsed ? "chevron-right" : "chevron-down");
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "slide-select-eye";
      eye.dataset.groupEye = g.id;
      eye.setAttribute("aria-pressed", String(!g.hidden));
      eye.setAttribute("aria-label", groupLabel(g) + (g.hidden ? " 표시" : " 숨기기"));
      eye.title = g.hidden ? "표시" : "숨기기";
      icons?.setIcon(document, eye, g.hidden ? "eye-off" : "eye");
      const name = document.createElement("span");
      name.className = "slide-select-name";
      name.textContent = groupLabel(g);
      li.appendChild(toggleBtn);
      li.appendChild(eye);
      li.appendChild(name);
      return li;
    }

    function row(el, depth = 0) {
      const li = document.createElement("li");
      li.dataset.id = el.id;
      li.draggable = true;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(canvas.getSelectedIds().includes(el.id)));
      const effectiveHidden = Boolean(el.hidden) || Boolean(groupApi()?.isElementHidden?.(slide(), el.id));
      li.className = "slide-select-row" + (effectiveHidden ? " is-hidden" : "") + (depth > 0 ? " is-group-member" : "");
      if (depth > 0) li.dataset.depth = String(depth);
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "slide-select-eye";
      eye.dataset.eye = el.id;
      eye.setAttribute("aria-pressed", String(!el.hidden));
      eye.setAttribute("aria-label", displayName(el) + (el.hidden ? " 표시" : " 숨기기"));
      eye.title = el.hidden ? "표시" : "숨기기";
      icons?.setIcon(document, eye, el.hidden ? "eye-off" : "eye");
      const name = document.createElement("span");
      name.className = "slide-select-name";
      name.textContent = displayName(el);
      li.appendChild(eye);
      li.appendChild(name);
      return li;
    }

    function render() {
      const list = $("slide-select-list");
      if (!list) return;
      const all = els();
      const sl = slide();
      if (sl !== lastSlide) {
        lastSlide = sl;
        dragId = null;
        editing = false;
        selectedGroupId = null;
        collapsedGroups.clear();
      }
      if (selectedGroupId && !groupById(selectedGroupId)) selectedGroupId = null;
      const gs = groupsOf();
      if (gs.length === 0) {
        list.replaceChildren(...frontFirst(all).map((el) => row(el, 0)));
      } else {
        const items = [];
        const emittedGroups = new Set();
        const emitGroup = (g, depth) => {
          if (!g || emittedGroups.has(g.id)) return;
          emittedGroups.add(g.id);
          items.push(groupRow(g, depth));
          if (collapsedGroups.has(g.id)) return;
          for (const mid of [...g.members].reverse()) {
            const sub = groupById(mid);
            if (sub) emitGroup(sub, depth + 1);
            else {
              const el = byId(mid);
              if (el) items.push(row(el, depth + 1));
            }
          }
        };
        const api = groupApi();
        for (const el of frontFirst(all)) {
          const top = api?.topOf?.(sl, el.id) || el.id;
          if (top !== el.id) {
            emitGroup(groupById(top), 0);
          } else {
            items.push(row(el, 0));
          }
        }
        list.replaceChildren(...items);
      }
      for (const id of ["btn-slide-select-show-all", "btn-slide-select-hide-all"]) {
        const btn = $(id);
        if (btn) btn.disabled = all.length === 0;
      }
    }

    function toggle(id) {
      const el = byId(id);
      if (!el) return;
      const next = !el.hidden;
      canvas.updateElement(id, { hidden: next });
      render();
      say(displayName(byId(id) || el) + (next ? ": 숨김" : ": 표시"));
    }

    function toggleGroup(gid) {
      const g = groupById(gid);
      if (!g) return;
      const next = !g.hidden;
      canvas.mutateWithUndo(() => {
        const target = groupById(gid);
        if (!target) return false;
        if (next) target.hidden = true;
        else delete target.hidden;
        return true;
      });
      render();
      say(groupLabel(groupById(gid) || g) + (next ? ": 숨김" : ": 표시"));
    }

    // 모두 표시 and 모두 숨기기 are one undo step.
    function setAll(hidden) {
      const sl = slide();
      const changedEl = els().some((e) => Boolean(e.hidden) !== hidden);
      const changedGrp = groupsOf().some((g) => Boolean(g.hidden) !== hidden);
      if (!changedEl && !changedGrp) return;
      canvas.mutateWithUndo((all) => {
        for (const el of all) {
          if (hidden) el.hidden = true;
          else delete el.hidden;
        }
        for (const g of sl?.groups || []) {
          if (hidden) g.hidden = true;
          else delete g.hidden;
        }
      });
      render();
      say(hidden ? "모든 개체를 숨겼습니다" : "모든 개체를 표시했습니다");
    }

    function moveTo(id, next) {
      canvas.mutateWithUndo((all) => {
        const byOrder = new Map(all.map((e) => [e.id, e]));
        all.splice(0, all.length, ...next.map((x) => byOrder.get(x)));
      });
      render();
      say("순서를 바꿨습니다");
    }

    function shift(id, by) {
      const order = els().map((e) => e.id);
      const i = order.indexOf(id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= order.length) return;
      const next = [...order];
      [next[i], next[j]] = [next[j], next[i]];
      moveTo(id, next);
    }

    // The name typed in place of the row's name, as the sheet tab's: Enter or leaving the field keeps it, Esc drops it.
    function startRename(id) {
      const li = [...($("slide-select-list")?.children ?? [])].find((row) => row.dataset.id === id);
      const el = byId(id);
      if (!li || !el || editing) return;
      const span = li.querySelector(".slide-select-name");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "sheet-tab-edit slide-select-edit";
      input.value = displayName(el);
      input.maxLength = 64;
      input.setAttribute("aria-label", "개체 이름");
      span.hidden = true;
      span.before(input);
      editing = true;
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        editing = false;
        const text = host.__CONSORSOFFICE_SLIDE_FX__.cleanObjectName(input.value);
        input.remove();
        if (commit && text !== displayName(el)) {
          // An empty name gives the object the name it has anyway (`텍스트 상자 3`).
          canvas.updateElement(id, { name: text });
          say(text === "" ? "이름을 되돌렸습니다" : "이름을 바꿨습니다");
        }
        render();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation?.();
        if (ev.key === "Enter") {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
      input.focus();
      input.select?.();
    }

    function startRenameGroup(gid) {
      const li = [...($("slide-select-list")?.children ?? [])].find((r) => r.dataset.groupId === gid);
      const g = groupById(gid);
      if (!li || !g || editing) return;
      const span = li.querySelector(".slide-select-name");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "sheet-tab-edit slide-select-edit";
      input.value = groupLabel(g);
      input.maxLength = 64;
      input.setAttribute("aria-label", "그룹 이름");
      span.hidden = true;
      span.before(input);
      editing = true;
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        editing = false;
        const text = host.__CONSORSOFFICE_SLIDE_FX__.cleanObjectName(input.value);
        input.remove();
        if (commit && text !== groupLabel(g)) {
          canvas.mutateWithUndo(() => {
            const target = groupById(gid);
            if (!target) return false;
            if (text && text !== target.id) target.name = text;
            else delete target.name;
            return true;
          });
          say(text === "" ? "그룹 이름을 되돌렸습니다" : "그룹 이름을 바꿨습니다");
        }
        render();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation?.();
        if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
        else if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
      });
      input.addEventListener("blur", () => finish(true));
      input.focus();
      input.select?.();
    }

    function open() {
      if (canvas.getElements().length === 0) say("이 슬라이드에는 개체가 없습니다");
      else say("");
      render();
      kit.openDockedDialog(DIALOG, () => {
        if (!editing) kit.closeDialog(DIALOG);
      });
    }

    function togglePane() {
      const dlg = $(DIALOG);
      if (dlg?.open) kit.closeDialog(DIALOG);
      else open();
    }

    function hasForegroundModal() {
      return kit.isForegroundModalOpen();
    }

    function handleKeydown(ev) {
      if (hasForegroundModal() || ev.defaultPrevented) return false;
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.key === "F10") {
        ev.preventDefault?.();
        togglePane();
        return true;
      }
      if (ev.key === "Escape" && !editing && $(DIALOG)?.open) {
        ev.preventDefault?.();
        kit.closeDialog(DIALOG);
        return true;
      }
      return false;
    }

    function bind() {
      const bindDialog = () => {
        const list = $("slide-select-list");
        list?.addEventListener("click", (ev) => {
          const fold = ev.target?.closest?.("[data-group-fold]");
          if (fold) {
            const gid = fold.dataset.groupFold;
            if (collapsedGroups.has(gid)) collapsedGroups.delete(gid);
            else collapsedGroups.add(gid);
            render();
            return;
          }
          const gEye = ev.target?.closest?.("[data-group-eye]");
          if (gEye) return toggleGroup(gEye.dataset.groupEye);
          const eye = ev.target?.closest?.("[data-eye]");
          if (eye) return toggle(eye.dataset.eye);
          const gLi = ev.target?.closest?.("li[data-group-id]");
          if (gLi && !ev.target?.closest?.("input")) {
            selectedGroupId = gLi.dataset.groupId;
            const leaves = groupApi()?.leavesOf?.(slide(), selectedGroupId) || [];
            if (leaves.length > 0) canvas.setSelectedIds(leaves);
            render();
            return;
          }
          const li = ev.target?.closest?.("li[data-id]");
          if (!li || ev.target?.closest?.("input")) return;
          selectedGroupId = null;
          canvas.setSelectedIds([li.dataset.id]);
          render();
        });
        list?.addEventListener("dblclick", (ev) => {
          const gLi = ev.target?.closest?.("li[data-group-id]");
          if (gLi && !ev.target?.closest?.("[data-group-eye], [data-group-fold], input")) {
            startRenameGroup(gLi.dataset.groupId);
            return;
          }
          const li = ev.target?.closest?.("li[data-id]");
          if (li && !ev.target?.closest?.("[data-eye], input")) startRename(li.dataset.id);
        });
        list?.addEventListener("dragstart", (ev) => {
          const li = ev.target?.closest?.("li[data-id]");
          if (!li || editing) return;
          dragId = li.dataset.id;
          ev.dataTransfer?.setData?.(MIME, dragId);
          if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
        });
        list?.addEventListener("dragover", (ev) => {
          if (dragId && ev.target?.closest?.("li[data-id]")) {
            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
          }
        });
        list?.addEventListener("drop", (ev) => {
          const target = ev.target?.closest?.("li[data-id]");
          const id = dragId;
          dragId = null;
          if (!id || !target) return;
          ev.preventDefault();
          // The list is front-first, so a row dropped on another takes that row's place: in front of it when it came from behind.
          const order = els().map((e) => e.id);
          const next = reorder(order, id, target.dataset.id, order.indexOf(id) > order.indexOf(target.dataset.id));
          if (next) moveTo(id, next);
        });
        list?.addEventListener("dragend", () => { dragId = null; });
        const selected = () => canvas.getSelectedIds().at(-1) || null;
        $("btn-slide-select-front")?.addEventListener("click", () => { const id = selected(); if (id) shift(id, 1); });
        $("btn-slide-select-back")?.addEventListener("click", () => { const id = selected(); if (id) shift(id, -1); });
        $("btn-slide-select-rename")?.addEventListener("click", () => {
          if (selectedGroupId && groupById(selectedGroupId)) startRenameGroup(selectedGroupId);
          else { const id = selected(); if (id) startRename(id); else say("이름을 바꿀 개체를 먼저 고르세요"); }
        });
        $("btn-slide-select-show-all")?.addEventListener("click", () => setAll(false));
        $("btn-slide-select-hide-all")?.addEventListener("click", () => setAll(true));
        $(DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", () => kit.closeDialog(DIALOG)));
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    function run(act) {
      if (act !== "select-pane") return false;
      open();
      return true;
    }

    return {
      run,
      bind,
      open,
      render,
      handleKeydown,
      onRender: () => { if ($(DIALOG)?.open && !editing) render(); },
      closeAll: () => { dragId = null; editing = false; selectedGroupId = null; collapsedGroups.clear(); kit.closeDialog(DIALOG); },
    };
  }

  host.__CONSORSOFFICE_SLIDE_SELECT_PANE_RULES__ = { displayName, frontFirst, reorder };
  host.__CONSORSOFFICE_CREATE_SLIDE_SELECT_PANE__ = createSlideSelectPane;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
