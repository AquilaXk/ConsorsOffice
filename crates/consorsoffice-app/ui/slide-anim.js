(function (host) {
  "use strict";

  // Object animations of the slide editor (PD-394): the effects of the "애니메이션" menu (entrance,
  // emphasis, exit; start on click, with the previous or after the previous), and the "애니메이션 창"
  // dialog that lists them in order for changing the effect, the start, the side, the duration and
  // the delay, for moving them up and down and for removing them. The player is in slide-show-anim.js.
  const CLASS_LABELS = Object.freeze({ entrance: "나타내기", emphasis: "강조", exit: "끝내기", path: "이동 경로" });
  const EFFECT_LABELS = Object.freeze({
    "path:motionPath": "사용자 지정 경로",
    "entrance:appear": "나타내기", "entrance:fade": "페이드", "entrance:fly": "날아오기", "entrance:wipe": "닦아내기", "entrance:zoom": "확대",
    "entrance:shape": "도형", "entrance:wheel": "바퀴", "entrance:split": "분할", "entrance:float": "올라오기",
    "entrance:blinds": "블라인드", "entrance:swivel": "회전 축",
    "entrance:checkerboard": "체커보드", "entrance:randomBar": "무작위 선", "entrance:wedge": "쐐기", "entrance:bounce": "바운스", "entrance:growAndTurn": "확대 및 회전",
    "emphasis:spin": "회전", "emphasis:growShrink": "확대/축소", "emphasis:pulse": "펄스", "emphasis:lineColor": "색 윤곽선", "emphasis:teeter": "흔들기",
    "emphasis:transparency": "투명도", "emphasis:fillColor": "채우기 색", "emphasis:fontColor": "글꼴 색", "emphasis:lighten": "밝게", "emphasis:darken": "어둡게",
    "exit:appear": "사라지기", "exit:fade": "페이드", "exit:fly": "날아가기", "exit:wipe": "닦아내기", "exit:zoom": "축소",
    "exit:shape": "도형", "exit:wheel": "바퀴", "exit:split": "분할", "exit:float": "올라가기",
    "exit:blinds": "블라인드", "exit:swivel": "회전 축",
    "exit:checkerboard": "체커보드", "exit:randomBar": "무작위 선", "exit:wedge": "쐐기", "exit:bounce": "바운스", "exit:growAndTurn": "확대 및 회전",
  });
  const COLOR_EFFECTS = new Set(["lineColor", "fillColor", "fontColor"]);
  // 효과 옵션 of the effects that have one (PD-455): the choices by the value of `option`, as the file engine counts them.
  const OPTION_LABELS = Object.freeze({
    shape: [[0, "원"], [1, "상자"], [2, "마름모"], [3, "더하기"]],
    wheel: [[1, "1 스포크"], [2, "2 스포크"], [3, "3 스포크"], [4, "4 스포크"], [8, "8 스포크"]],
    split: [[2, "세로 안쪽"], [3, "세로 바깥쪽"], [0, "가로 안쪽"], [1, "가로 바깥쪽"]],
  });
  const KIND_LABELS = Object.freeze({ textbox: "텍스트 상자", shape: "도형", image: "그림", table: "표", chart: "차트" });
  const START_LABELS = Object.freeze({ onClick: "클릭", withPrevious: "함께", afterPrevious: "다음" });
  const STARTS = new Set(["onClick", "withPrevious", "afterPrevious"]);
  const SIDE_VALUES = new Set(["left", "right", "top", "bottom"]);
  const DIRECTED = new Set(["fly", "wipe", "shape", "blinds", "checkerboard", "randomBar"]);
  const SIDE_DIRS = Object.freeze([["bottom", "아래에서"], ["top", "위에서"], ["left", "왼쪽에서"], ["right", "오른쪽에서"]]);
  const SHAPE_DIRS = Object.freeze([["in", "안쪽"], ["out", "바깥쪽"]]);
  const DEFAULT_MS = 500;
  const DIALOG = "slide-anim-dialog";

  function createSlideAnim(deps, canvas) {
    const { document, slideDeckState: deck, getActiveSlideIndex, pushUndoSnapshot, noteActivity } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const groupApi = () => host.__CONSORSOFFICE_SLIDE_GROUP__;
    const $ = (id) => document.getElementById(id);
    const say = (msg) => {
      const fb = $("status-command-feedback");
      if (fb) fb.textContent = msg;
    };
    let working = [];
    let current = -1;
    let filling = false;
    let boundSlide = null;

    const resetWorking = () => {
      working = [];
      current = -1;
      boundSlide = null;
    };
    const activeSlideChanged = () => Boolean(boundSlide && boundSlide !== slide());

    const slide = () => deck[getActiveSlideIndex()];
    const effectKey = (a) => a.class + ":" + a.effect;

    function targetLabel(id) {
      const sl = slide();
      const el = (sl?.elements || []).find((e) => e.id === id);
      if (!el) return "그룹";
      const text = el.kind === "textbox" || el.kind === "shape" ? String(el.text || "").replace(/\s+/g, " ").trim().slice(0, 16) : "";
      return (KIND_LABELS[el.kind] || "개체") + (text ? ": " + text : "");
    }

    // Effects of the effect menu for what is selected: one per selected object or group.
    function addEffect(cls, effect) {
      const sl = slide();
      const ids = canvas.getSelectedIds();
      if (!sl || ids.length === 0) return say("개체를 먼저 선택하세요");
      const targets = [...new Set(ids.map((id) => groupApi().topOf(sl, id)))];
      const existing = Array.isArray(sl.anims) ? sl.anims : [];
      const maxAnims = host.__CONSORSOFFICE_SLIDE_EXT__.MAX_ANIMS ?? 256;
      if (existing.length + targets.length > maxAnims) return say("슬라이드당 애니메이션 수 한도(" + maxAnims + "개)를 초과했습니다");
      pushUndoSnapshot(false);
      const option = host.__CONSORSOFFICE_SLIDE_EXT__.defaultOption(cls, effect);
      const direction = effect === "shape" ? (cls === "exit" ? "out" : "in") : "bottom";
      const added = targets.map((target) => ({ target, class: cls, effect, start: "onClick", durationMs: DEFAULT_MS, delayMs: 0, direction, option }));
      sl.anims = [...existing, ...added];
      noteActivity();
      return say("애니메이션 추가: " + EFFECT_LABELS[cls + ":" + effect]);
    }

    // ---- 애니메이션 창 ---------------------------------------------------------------------------

    function describe(a, i) {
      const trigger = a.trigger ? `, 트리거: ${targetLabel(a.trigger)}` : "";
      const sndLabel = a.sound ? (host.__CONSORSOFFICE_SLIDE_PARITY__?.SOUND_LABELS?.[a.sound] || a.sound) : "";
      const snd = sndLabel ? `, 소리: ${sndLabel}` : "";
      return `${i + 1}. ${targetLabel(a.target)} (${CLASS_LABELS[a.class]}: ${EFFECT_LABELS[effectKey(a)]}, ${START_LABELS[a.start]}${trigger}${snd})`;
    }

    // 트리거 (PD-408): the effect starts with the slide's own clicks, or when the click of one of the slide's objects.
    function fillTriggers(a) {
      const select = $("slide-anim-trigger");
      if (!select) return;
      const objects = (slide()?.elements || []).filter((e) => e.id !== a.target);
      select.replaceChildren(...[{ id: "", label: "슬라이드의 클릭 순서에 따라" }, ...objects.map((e) => ({ id: e.id, label: "다음을 클릭할 때 효과 시작: " + targetLabel(e.id) }))].map((o) => {
        const option = document.createElement("option");
        option.value = o.id;
        option.textContent = o.label;
        return option;
      }));
      kit.setSelect("slide-anim-trigger", a.trigger || "");
    }

    function fillDirection(a) {
      const select = $("slide-anim-direction");
      if (!select) return;
      const isShape = a.effect === "shape";
      const choices = isShape ? SHAPE_DIRS : SIDE_DIRS;
      select.replaceChildren(...choices.map(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }));
      const value = isShape
        ? (a.direction === "in" || a.direction === "out" ? a.direction : (a.class === "exit" ? "out" : "in"))
        : (["left", "right", "top", "bottom"].includes(a.direction) ? a.direction : "bottom");
      kit.setSelect("slide-anim-direction", value);
      select.disabled = !DIRECTED.has(a.effect);
    }

    // The 효과 옵션 select holds the choices of the effect `a` has and is off for an effect without any.
    function fillOption(a) {
      const select = $("slide-anim-option");
      if (!select) return;
      const choices = Object.hasOwn(OPTION_LABELS, a.effect) ? OPTION_LABELS[a.effect] : [];
      if (choices.length === 0) {
        const empty = document.createElement("option");
        empty.value = "";
        empty.textContent = "없음";
        select.replaceChildren(empty);
        select.disabled = true;
        kit.setSelect("slide-anim-option", "");
        return;
      }
      select.replaceChildren(...choices.map(([value, label]) => {
        const option = document.createElement("option");
        option.value = String(value);
        option.textContent = label;
        return option;
      }));
      select.disabled = false;
      kit.setSelect("slide-anim-option", String(a.option));
    }

    function renderList() {
      const list = $("slide-anim-list");
      if (!list) return;
      list.replaceChildren(...working.map((a, i) => {
        const li = document.createElement("li");
        li.dataset.index = String(i);
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === current));
        li.textContent = describe(a, i);
        return li;
      }));
      const a = working[current];
      for (const id of ["slide-anim-effect", "slide-anim-start", "slide-anim-direction", "slide-anim-option", "slide-anim-color", "slide-anim-duration", "slide-anim-delay", "slide-anim-trigger", "slide-anim-sound", "btn-slide-anim-up", "btn-slide-anim-down", "btn-slide-anim-remove"]) {
        const el = $(id);
        if (el) el.disabled = !a;
      }
      const play = $("btn-slide-anim-play");
      if (play) play.disabled = working.length === 0;
      const colorRow = $("slide-anim-color-row");
      if (colorRow) colorRow.hidden = !a || !COLOR_EFFECTS.has(a.effect);
      if (!a) return;
      filling = true;
      fillTriggers(a);
      kit.setSelect("slide-anim-effect", effectKey(a));
      kit.setSelect("slide-anim-start", a.start);
      fillDirection(a);
      fillOption(a);
      if (COLOR_EFFECTS.has(a.effect)) {
        const hex = host.__CONSORSOFFICE_SLIDE_FX__.hex6(a.color, "ED7D31").toLowerCase();
        kit.setVal("slide-anim-color", "#" + hex);
      }
      kit.setVal("slide-anim-duration", String(a.durationMs / 1000));
      kit.setVal("slide-anim-delay", String(a.delayMs / 1000));
      kit.setSelect("slide-anim-sound", a.sound || "");
      filling = false;
    }

    function openPane(mode = "panel") {
      const sl = slide();
      if (!sl) return;
      boundSlide = sl;
      working = structuredClone(Array.isArray(sl.anims) ? sl.anims : []);
      current = working.length > 0 ? 0 : -1;
      kit.note("slide-anim-status", "");
      const dlg = $(DIALOG);
      const panel = mode !== "options";
      if (dlg) dlg.dataset.animMode = panel ? "panel" : "options";
      const title = $("slide-anim-dialog-title");
      if (title) title.textContent = panel ? "애니메이션 창" : "효과 옵션";
      renderList();
      kit.openDockedDialog(DIALOG);
    }

    function play() {
      host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("anim-preview");
    }

    function handleKeydown(ev) {
      if (ev.key !== "Escape" || ev.defaultPrevented || kit.isForegroundModalOpen()) return false;
      const dlg = $(DIALOG);
      if (!dlg?.open) return false;
      if (dlg.querySelector?.(".custom-select.open, .sb-hl-palette:not([hidden])")) return false;
      ev.preventDefault?.();
      kit.closeDialog(DIALOG);
      return true;
    }

    // The edit controls write into the entry that is selected in the list.
    function readControls() {
      if (activeSlideChanged()) {
        onSlideChange();
        return;
      }
      if (!$(DIALOG)?.open) return;
      const a = working[current];
      if (!a || filling) return;
      const effectValue = String(kit.val("slide-anim-effect") || "");
      if (!Object.hasOwn(EFFECT_LABELS, effectValue)) return;
      const [cls, effect] = effectValue.split(":");
      const ms = (id) => {
        const n = Number(kit.val(id));
        return Math.round(Math.max(0, Math.min(60, Number.isFinite(n) ? n : 0)) * 1000);
      };
      const changedEffect = a.class !== cls || a.effect !== effect;
      const fallbackDir = effect === "shape" ? (cls === "exit" ? "out" : "in") : "bottom";
      const rawDir = kit.val("slide-anim-direction");
      const nextDir = changedEffect
        ? fallbackDir
        : effect === "shape"
          ? (rawDir === "in" || rawDir === "out" ? rawDir : fallbackDir)
          : (SIDE_VALUES.has(rawDir) ? rawDir : "bottom");
      const startValue = kit.val("slide-anim-start");
      const start = STARTS.has(startValue) ? startValue : "onClick";
      const durationMs = ms("slide-anim-duration");
      const delayMs = ms("slide-anim-delay");
      Object.assign(a, { class: cls, effect, start, direction: nextDir, durationMs, delayMs });
      kit.setVal("slide-anim-duration", String(durationMs / 1000));
      kit.setVal("slide-anim-delay", String(delayMs / 1000));
      // A new effect starts with its own default option; the same effect takes the one chosen.
      const slideExt = host.__CONSORSOFFICE_SLIDE_EXT__;
      a.option = changedEffect ? slideExt.defaultOption(cls, effect) : slideExt.optionOf(cls, effect, Number(kit.val("slide-anim-option")));
      if (changedEffect) {
        filling = true;
        try {
          fillDirection(a);
          fillOption(a);
        } finally {
          filling = false;
        }
      }
      const colorRow = $("slide-anim-color-row");
      if (colorRow) colorRow.hidden = !COLOR_EFFECTS.has(effect);
      if (COLOR_EFFECTS.has(effect)) {
        const chosen = host.__CONSORSOFFICE_SLIDE_FX__.hex6(kit.val("slide-anim-color"), "");
        if (chosen) a.color = chosen;
        else delete a.color;
      } else {
        delete a.color;
      }
      // A path effect keeps its path (a line down when it had none), any other effect has none; the trigger is a click on another object.
      if (effect === "motionPath") a.path ??= host.__CONSORSOFFICE_SLIDE_ANIM_PATH__.PRESETS.down;
      else delete a.path;
      if (kit.val("slide-anim-trigger")) a.trigger = kit.val("slide-anim-trigger");
      else delete a.trigger;
      const snd = kit.val("slide-anim-sound");
      if (snd) a.sound = snd;
      else delete a.sound;
      const li = $("slide-anim-list")?.children[current];
      if (li) li.textContent = describe(a, current);
      const direction = $("slide-anim-direction");
      if (direction) direction.disabled = !DIRECTED.has(a.effect);
    }

    function move(by) {
      if (activeSlideChanged()) {
        onSlideChange();
        return;
      }
      if (!$(DIALOG)?.open) return;
      const to = current + by;
      if (current < 0 || to < 0 || to >= working.length) return;
      [working[current], working[to]] = [working[to], working[current]];
      current = to;
      renderList();
    }

    function remove() {
      if (activeSlideChanged()) {
        onSlideChange();
        return;
      }
      if (!$(DIALOG)?.open || current < 0) return;
      working.splice(current, 1);
      current = Math.min(current, working.length - 1);
      renderList();
    }

    function commit() {
      const sl = slide();
      const dlg = $(DIALOG);
      if (!dlg?.open || !boundSlide || activeSlideChanged() || boundSlide !== sl) {
        if (dlg?.open) kit.closeDialog(DIALOG);
        resetWorking();
        return;
      }
      kit.closeDialog(DIALOG);
      pushUndoSnapshot(false);
      sl.anims = working.map((a) => ({ ...a }));
      noteActivity();
      resetWorking();
    }

    // The panel follows the active slide, not the one it was opened on: a slide switch or deck render drops the draft.
    function onSlideChange() {
      const dlg = $(DIALOG);
      if (dlg?.open) kit.closeDialog(DIALOG);
      resetWorking();
    }

    // ---- menu entry ------------------------------------------------------------------------------

    // Runs a menu act of this module (`anim-pane`, `anim-options`, or `anim:<class>:<effect>`); false for any other act.
    function run(act) {
      if (act === "anim-pane") {
        openPane("panel");
        return true;
      }
      if (act === "anim-options") {
        openPane("options");
        return true;
      }
      const m = /^anim:(entrance|emphasis|exit):(\w+)$/.exec(act);
      if (!m || !Object.hasOwn(EFFECT_LABELS, m[1] + ":" + m[2])) return false;
      addEffect(m[1], m[2]);
      return true;
    }

    function bind() {
      const bindDialog = () => {
        $("slide-anim-list")?.addEventListener("click", (ev) => {
          const li = ev.target?.closest?.("li[data-index]");
          if (!li) return;
          current = Number(li.dataset.index);
          renderList();
        });
        kit.bindColors(["slide-anim-color"]);
        for (const id of ["slide-anim-effect", "slide-anim-start", "slide-anim-direction", "slide-anim-option", "slide-anim-color", "slide-anim-duration", "slide-anim-delay", "slide-anim-trigger", "slide-anim-sound"]) $(id)?.addEventListener("change", readControls);
        $("btn-slide-anim-up")?.addEventListener("click", () => move(-1));
        $("btn-slide-anim-down")?.addEventListener("click", () => move(1));
        $("btn-slide-anim-remove")?.addEventListener("click", remove);
        $("btn-slide-anim-play")?.addEventListener("click", play);
        $("btn-slide-anim-ok")?.addEventListener("click", commit);
        $(DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog(DIALOG)));
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    return {
      bind, run, addEffect, openPane, handleKeydown, onSlideChange,
      closeAll: () => {
        kit.closeDialog(DIALOG);
        resetWorking();
      },
    };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_ANIM__ = createSlideAnim;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
