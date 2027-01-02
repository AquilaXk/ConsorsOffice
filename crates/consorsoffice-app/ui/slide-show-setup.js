(function (host) {
  "use strict";

  // 슬라이드 쇼 > 쇼 설정 and 화면 전환 of the slide editor (`ECMA-376-1` §§19.2.1.27, 19.5, `PD-398` / `PD-415`).
  // 쇼 설정 stores deck-wide show controls (`showLoop`, `manualAdvance`), while 화면 전환 stores per-slide
  // transition effects, directional sides, click advance (`noClickAdvance` off), and auto-advance timing (`advanceAfterMs`).
  // The show drives playback via `slide-show-timing.js` and the transition rules in `styles.css`.
  const ext = host.__CONSORSOFFICE_SLIDE_EXT__;
  const AXIS_EFFECTS = ext.TRANSITION_AXIS;
  const LR_ONLY_EFFECTS = ext.TRANSITION_LR_ONLY;
  const NO_DIRECTION = ext.TRANSITION_NO_DIRECTION;
  const MAX_SECONDS = 86400;
  const MAX_TRANSITION_MS = ext.MAX_TRANSITION_MS; // the file engine's limit for the run time of a transition (PD-443)
  const SHOW_DIALOG = "slide-show-dialog";
  const TRANS_DIALOG = "slide-trans-dialog";
  const SHOW_MONITORS = new Set(["auto", "primary", "secondary"]);
  const SHOW_RESOLUTIONS = new Set(["current", "1920x1080", "1280x720", "1024x768"]);
  const normalizeShowMonitor = (raw) => (SHOW_MONITORS.has(raw) ? raw : "auto");
  const normalizeShowResolution = (raw) => (SHOW_RESOLUTIONS.has(raw) ? raw : "current");

  function createSlideShowSetup(deps, canvas) {
    const { document, slideDeckState: deck, getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const $ = (id) => document.getElementById(id);
    const slide = () => deck[getActiveSlideIndex()];

    // ---- 쇼 설정 -----------------------------------------------------------------------------------

    function readShowDisplaySettings() {
      const first = deck[0] || {};
      return {
        monitor: normalizeShowMonitor(first.showMonitor),
        resolution: normalizeShowResolution(first.showResolution),
        usePresenterView: first.usePresenterView === true,
      };
    }

    function writeShowDisplaySettings(patch = {}, opts = {}) {
      const current = readShowDisplaySettings();
      const monitor = patch.monitor !== undefined ? normalizeShowMonitor(patch.monitor) : current.monitor;
      const resolution = patch.resolution !== undefined ? normalizeShowResolution(patch.resolution) : current.resolution;
      const usePresenterView = patch.usePresenterView !== undefined ? Boolean(patch.usePresenterView) : current.usePresenterView;
      if (opts.recordUndo !== false) pushUndoSnapshot(false);
      for (const s of deck) {
        s.showMonitor = monitor === "auto" ? undefined : monitor;
        s.showResolution = resolution === "current" ? undefined : resolution;
        s.usePresenterView = usePresenterView || undefined;
      }
      const ribMon = $("slide-ribbon-monitor");
      if (ribMon && ribMon.value !== monitor) {
        ribMon.value = monitor;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(ribMon);
      }
      const ribRes = $("slide-ribbon-resolution");
      if (ribRes && ribRes.value !== resolution) {
        ribRes.value = resolution;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(ribRes);
      }
      const overlay = $("slide-show-overlay");
      if (overlay && !overlay.hidden) {
        overlay.dataset.showMonitor = monitor;
        overlay.dataset.showResolution = resolution;
      }
      host.__CONSORSOFFICE_DOC_SHARED_BUFFER__?.notifyLocalMutation?.();
      noteActivity();
      return { monitor, resolution, usePresenterView };
    }

    function openShowSetup() {
      const first = deck[0] || {};
      const display = readShowDisplaySettings();
      kit.note("slide-show-status", "");
      kit.setChecked("slide-show-loop", first.showLoop === true);
      kit.setChecked("slide-show-manual", first.manualAdvance === true);
      kit.setChecked("slide-show-timed", first.manualAdvance !== true);
      kit.setSelect("slide-show-monitor", display.monitor);
      kit.setSelect("slide-show-resolution", display.resolution);
      kit.setChecked("slide-show-use-presenter", display.usePresenterView);
      kit.openDialog(SHOW_DIALOG);
      $("btn-slide-show-ok")?.focus?.();
    }

    function applyShowSetup() {
      const loop = kit.checked("slide-show-loop");
      const manual = kit.checked("slide-show-manual");
      const monitor = normalizeShowMonitor(kit.val("slide-show-monitor"));
      const resolution = normalizeShowResolution(kit.val("slide-show-resolution"));
      const usePresenterView = kit.checked("slide-show-use-presenter");
      kit.closeDialog(SHOW_DIALOG);
      pushUndoSnapshot(false);
      for (const s of deck) {
        s.showLoop = loop || undefined;
        s.manualAdvance = manual || undefined;
        s.showMonitor = monitor === "auto" ? undefined : monitor;
        s.showResolution = resolution === "current" ? undefined : resolution;
        s.usePresenterView = usePresenterView || undefined;
      }
      writeShowDisplaySettings({ monitor, resolution, usePresenterView }, { recordUndo: false });
    }

    // ---- 화면 전환 ---------------------------------------------------------------------------------

    // The side controls follow the effect: none for an effect without a side, a direction list, or the axis of a split.
    function syncDirection() {
      const effect = codec.normalizeTransition(kit.val("slide-trans-effect"));
      const axis = AXIS_EFFECTS.has(effect);
      const lrOnly = LR_ONLY_EFFECTS.has(effect);
      // A select is drawn as a `.custom-select` wrapper, so the wrapper is what is shown or hidden.
      const show = (id, on) => {
        const el = $(id);
        if (!el) return;
        el.hidden = !on;
        const wrap = el.parentElement?.classList?.contains("custom-select") ? el.parentElement : el;
        wrap.style.display = on ? "" : "none";
        el.disabled = NO_DIRECTION.has(effect);
      };
      show("slide-trans-dir", !axis);
      show("slide-trans-axis", axis);
      const dirEl = $("slide-trans-dir");
      if (dirEl) {
        const wrap = dirEl.parentElement?.classList?.contains("custom-select") ? dirEl.parentElement : null;
        for (const v of ["top", "bottom"]) {
          const opt = dirEl.querySelector(`option[value="${v}"]`);
          if (opt) opt.disabled = lrOnly;
          const row = wrap?.querySelector(`.custom-select-option[data-value="${v}"]`);
          if (row) row.disabled = lrOnly;
        }
        if (lrOnly && (dirEl.value === "top" || dirEl.value === "bottom")) {
          kit.setSelect("slide-trans-dir", "left");
        }
      }
    }

    // ---- 전환 ▸ 타이밍: 소리와 기간 (PD-443) -----------------------------------------------------------------------------------

    // The sound the dialog will set: `{ name, mediaId }` (a clip), preset name string, "stop", or null for none (PD-443, PD-1104).
    const SOUND_PRESETS = ext.TRANSITION_SOUND_PRESETS || new Set(["chime", "applause", "click", "laser", "whoosh", "drumroll", "camera"]);
    let sound = null;
    let soundPreset = null;
    let soundStop = false;
    const media = () => host.__CONSORSOFFICE_SLIDE_MEDIA__;

    // 소리 lists 없음, 이전 소리 중지, 7 built-in presets, the slide's custom sound (by name) and [다른 소리...].
    function syncSoundList() {
      const list = $("slide-trans-sound");
      if (!list) return;
      list.querySelector("option[data-current]")?.remove();
      if (sound) {
        const current = document.createElement("option");
        current.value = "current";
        current.dataset.current = "";
        current.textContent = sound.name;
        list.insertBefore(current, list.querySelector('option[value="other"]'));
      }
      const selected = sound ? "current" : soundPreset ? soundPreset : soundStop ? "stop" : "none";
      kit.setSelect("slide-trans-sound", selected);
      const loopBox = $("slide-trans-sound-loop");
      if (loopBox) loopBox.disabled = !sound && !soundPreset;
    }

    function onSoundChosen() {
      const choice = kit.val("slide-trans-sound");
      if (choice === "none") {
        sound = null; soundPreset = null; soundStop = false;
      } else if (choice === "stop") {
        sound = null; soundPreset = null; soundStop = true;
      } else if (choice === "other") {
        syncSoundList();
        $("slide-trans-sound-file")?.click?.();
        return;
      } else if (SOUND_PRESETS.has(choice)) {
        sound = null; soundPreset = choice; soundStop = false;
      }
      const loopBox = $("slide-trans-sound-loop");
      if (loopBox) {
        loopBox.disabled = !sound && !soundPreset;
        if (loopBox.disabled) loopBox.checked = false;
      }
    }

    async function onSoundFile(file) {
      const taken = await media()?.registerAudioFile(file, deck);
      if (!taken || taken.error) return kit.note("slide-trans-status", taken?.error || "소리를 넣지 못했습니다.");
      sound = { name: taken.name, mediaId: taken.id };
      soundPreset = null;
      soundStop = false;
      kit.note("slide-trans-status", "");
      return syncSoundList();
    }

    // The run time in the box as milliseconds (blank is the show's own), or null for a value outside 0~60 seconds.
    function durationMs() {
      const text = String(kit.val("slide-trans-duration")).trim();
      if (text === "") return undefined;
      const ms = Math.round(Number(text) * 1000);
      return Number.isFinite(ms) && ms >= 0 && ms <= MAX_TRANSITION_MS ? ms : null;
    }

    function openTransition() {
      const s = slide();
      if (!s) return;
      sound = s.transitionSound ? { ...s.transitionSound } : null;
      soundPreset = !sound && typeof s.transitionSoundPreset === "string" && SOUND_PRESETS.has(s.transitionSoundPreset) ? s.transitionSoundPreset : null;
      soundStop = !sound && !soundPreset && s.transitionSoundStop === true;
      kit.setChecked("slide-trans-sound-loop", (sound || soundPreset) && s.transitionSoundLoop === true);
      syncSoundList();
      const ms = ext.normalizeTransitionMs(s.transitionMs);
      kit.setVal("slide-trans-duration", ms !== undefined ? String(ms / 1000) : "");
      kit.note("slide-trans-status", "");
      const effect = codec.normalizeTransition(s.transition);
      const dir = ext.transitionDirFor(effect, s.transitionDir);
      kit.setSelect("slide-trans-effect", effect);
      kit.setSelect("slide-trans-dir", dir || "left");
      kit.setSelect("slide-trans-axis", dir === "top" ? "top" : "left");
      kit.setChecked("slide-trans-click", s.noClickAdvance !== true);
      const wait = ext.normalizeAdvanceAfterMs(s.advanceAfterMs);
      kit.setChecked("slide-trans-timed", wait !== undefined);
      kit.setVal("slide-trans-seconds", String((wait !== undefined ? wait : 5000) / 1000));
      syncDirection();
      kit.openDialog(TRANS_DIALOG);
      $("btn-slide-trans-ok")?.focus?.();
    }

    // The fields the dialog sets, as they go on a slide.
    function transitionFields() {
      const effect = codec.normalizeTransition(kit.val("slide-trans-effect"));
      const seconds = Math.min(MAX_SECONDS, Math.max(0, Number(kit.val("slide-trans-seconds")) || 0));
      const dir = NO_DIRECTION.has(effect)
        ? undefined
        : (ext.transitionDirFor(effect, AXIS_EFFECTS.has(effect) ? kit.val("slide-trans-axis") : kit.val("slide-trans-dir")) || "left");
      return {
        transition: effect,
        transitionDir: dir,
        noClickAdvance: kit.checked("slide-trans-click") ? undefined : true,
        advanceAfterMs: kit.checked("slide-trans-timed") ? Math.round(seconds * 1000) : undefined,
        transitionMs: durationMs(),
      };
    }

    function applyTransition(all) {
      if (durationMs() === null) return kit.note("slide-trans-status", "기간은 0~" + MAX_TRANSITION_MS / 1000 + "초여야 합니다.");
      const fields = transitionFields();
      kit.closeDialog(TRANS_DIALOG);
      pushUndoSnapshot(false);
      for (const s of all ? deck : [slide()]) {
        if (!s) continue;
        for (const [key, value] of Object.entries(fields)) {
          if (value === undefined) delete s[key];
          else s[key] = value;
        }
        // Every slide gets its own copy of the sound (a slide changed later must not change the others).
        if (sound) {
          s.transitionSound = { ...sound };
          delete s.transitionSoundPreset;
          delete s.transitionSoundStop;
        } else if (soundPreset) {
          delete s.transitionSound;
          s.transitionSoundPreset = soundPreset;
          delete s.transitionSoundStop;
        } else if (soundStop) {
          delete s.transitionSound;
          delete s.transitionSoundPreset;
          s.transitionSoundStop = true;
        } else {
          delete s.transitionSound;
          delete s.transitionSoundPreset;
          delete s.transitionSoundStop;
        }
        const loopOn = (sound || soundPreset) && kit.checked("slide-trans-sound-loop");
        if (loopOn) s.transitionSoundLoop = true;
        else delete s.transitionSoundLoop;
      }
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
    }

    const ACTS = { "show-setup": openShowSetup, "transition-dialog": openTransition };

    function run(act) {
      if (!Object.hasOwn(ACTS, act)) return false;
      ACTS[act]();
      return true;
    }

    function bind() {
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      whenHydrated(SHOW_DIALOG, () => {
        $("btn-slide-show-ok")?.addEventListener("click", applyShowSetup);
        $(SHOW_DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog(SHOW_DIALOG)));
      });
      whenHydrated(TRANS_DIALOG, () => {
        $("btn-slide-trans-ok")?.addEventListener("click", () => applyTransition(false));
        $("btn-slide-trans-all")?.addEventListener("click", () => applyTransition(true));
        $("slide-trans-effect")?.addEventListener("change", syncDirection);
        $("slide-trans-sound")?.addEventListener("change", onSoundChosen);
        const file = $("slide-trans-sound-file");
        file?.addEventListener("change", () => {
          const picked = file.files?.[0];
          file.value = "";
          if (picked) void Promise.resolve(onSoundFile(picked)).catch(() => kit.note("slide-trans-status", "소리를 넣지 못했습니다."));
        });
        $(TRANS_DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog(TRANS_DIALOG)));
      });
    }

    function applyTransitionToAll(effect, durationMs) {
      const normalized = codec.normalizeTransition(String(effect || "none"));
      const ms = Number.isFinite(durationMs) ? Math.max(0, Math.min(MAX_TRANSITION_MS, Math.round(durationMs))) : undefined;
      pushUndoSnapshot(false);
      for (const s of deck) {
        if (!s) continue;
        s.transition = normalized;
        const dir = NO_DIRECTION.has(normalized) ? undefined : (ext.transitionDirFor(normalized, s.transitionDir) || "left");
        if (dir) s.transitionDir = dir;
        else delete s.transitionDir;
        if (ms === undefined) delete s.transitionMs;
        else s.transitionMs = ms;
      }
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
      return true;
    }
    host.__CONSORSOFFICE_SLIDE_TRANSITION_API__ = { applyAll: applyTransitionToAll };
    host.__CONSORSOFFICE_SLIDE_SHOW_SETTINGS__ = Object.freeze({
      get: readShowDisplaySettings,
      set: writeShowDisplaySettings,
      monitors: Object.freeze(["auto", "primary", "secondary"]),
      resolutions: Object.freeze(["current", "1920x1080", "1280x720", "1024x768"]),
    });
    return { bind, run, closeAll: () => [SHOW_DIALOG, TRANS_DIALOG].forEach((id) => kit.closeDialog(id)), canvas };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_SHOW_SETUP__ = createSlideShowSetup;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
