// 검토 ▸ 비교 ▸ 비교·결합 (PD-467, PD-489): UI controller for comparing decks, toggling slide/object
// diff checkboxes, and applying selective merges in 1 undo step. Diff/merge core lives in `slide-compare-merge.js`.

(function (host) {
  "use strict";

  const DIALOG = "slide-compare-dialog";
  const MAX_SINGLE_IMAGE_BYTES = 32 * 1024 * 1024;
  const MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024;
  const MAX_LOCAL_IMAGES = 2048;
  const MAX_MATH_IMAGE_BYTES = 16 * 1024 * 1024;

  function hydrateIsolatedDeck(res, createEmptySlideStyleFields, M) {
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const slideExt = host.__CONSORSOFFICE_SLIDE_EXT__;
    const slideMedia = host.__CONSORSOFFICE_SLIDE_MEDIA__;
    const slideLists = host.__CONSORSOFFICE_SLIDE_LISTS__;
    const stageSize = host.__CONSORSOFFICE_SLIDE_STAGE_SIZE__;
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const images = new Map();
    const media = new Map();
    if (!Array.isArray(res?.slides) || res.slides.length === 0) return { slides: [], assets: { images, media } };

    const parseHeader = codec?.parseImageHeader;
    const imgByRef = new Map();
    let imgSeq = 0;
    let totalImageBytes = 0;

    function registerLocalImage(base64, maxBytes) {
      if (typeof base64 !== "string" || base64.length === 0 || !utils || typeof parseHeader !== "function") return null;
      if (images.size >= MAX_LOCAL_IMAGES) return null;
      let bytes = null;
      try { bytes = utils.base64ToBytes(base64); } catch { bytes = null; }
      if (!bytes || bytes.length === 0 || bytes.length > maxBytes || totalImageBytes + bytes.length > MAX_TOTAL_IMAGE_BYTES) return null;
      const header = parseHeader(bytes);
      if (!header || utils.imageAreaProblem(header)) return null;
      const imageId = "cmp-img-" + (++imgSeq);
      const mime = header.format === "jpg" || header.format === "jpeg" ? "image/jpeg" : "image/png";
      const entry = {
        imageId, base64, format: header.format, mime, bytesLen: bytes.length,
        naturalWidthPx: header.widthPx, naturalHeightPx: header.heightPx,
        fingerprint: M.fingerprintBase64(base64, mime),
      };
      images.set(imageId, entry);
      totalImageBytes += bytes.length;
      return entry;
    }

    for (const e of Array.isArray(res.images) ? res.images : []) {
      if (typeof e?.id !== "string" || typeof e.dataBase64 !== "string" || imgByRef.has(e.id)) continue;
      const entry = registerLocalImage(e.dataBase64, MAX_SINGLE_IMAGE_BYTES);
      if (entry) imgByRef.set(e.id, entry);
    }

    function resolveLocalPic(raw, maxBytes) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.imageRef === "string") {
        const ref = imgByRef.get(raw.imageRef);
        return ref && ref.bytesLen <= maxBytes ? ref : null;
      }
      const b64 = typeof raw.data === "string" && raw.data ? raw.data : (typeof raw.dataBase64 === "string" ? raw.dataBase64 : "");
      return b64 ? registerLocalImage(b64, maxBytes) : null;
    }

    const medByRef = new Map();
    const usedMedia = new Set();
    let medSeq = 0;
    let totalMediaBytes = 0;
    const formats = slideMedia?.FORMATS;
    const maxClipBytes = slideMedia?.MAX_CLIP_BYTES || 8 * 1024 * 1024;
    const maxTotalMedia = slideMedia?.MAX_TOTAL_BYTES || 10 * 1024 * 1024;

    for (const e of Array.isArray(res.media) ? res.media : []) {
      const ref = typeof e?.id === "string" ? e.id : "";
      const ext = String(e?.ext || "").toLowerCase();
      if (!ref || medByRef.has(ref) || !formats || !Object.hasOwn(formats, ext) || !utils) continue;
      let bytes = null;
      try { bytes = utils.base64ToBytes(e?.dataBase64); } catch { bytes = null; }
      if (!bytes || bytes.length === 0 || bytes.length > maxClipBytes || totalMediaBytes + bytes.length > maxTotalMedia) continue;
      if (!slideMedia.headerMatches(ext, bytes)) continue;
      const mediaId = "cmp-med-" + (++medSeq);
      media.set(mediaId, { mediaId, ext, ...formats[ext], bytes, fingerprint: ext + ":" + M.hashBytes64(bytes) });
      medByRef.set(ref, mediaId);
      totalMediaBytes += bytes.length;
    }

    const aspect = stageSize?.isKnownAspect?.(res?.aspect) ? res.aspect : "16:9";
    const deckOrientation = res?.orientation === "portrait" ? "portrait" : "landscape";
    const slides = res.slides.slice(0, M.MAX_COMPARE_SLIDES).map((rawSlide) => {
      let bg = rawSlide?.background;
      if (bg?.kind === "picture") {
        const pic = resolveLocalPic(bg, MAX_SINGLE_IMAGE_BYTES);
        bg = pic ? { kind: "picture", imageId: pic.imageId, mime: pic.mime } : null;
      }
      const slideInput = { ...rawSlide, background: bg, transitionSound: undefined };
      const orientation = slideInput?.orientation === "portrait" ? "portrait" : deckOrientation;
      const rawEls = Array.isArray(slideInput?.elements) ? slideInput.elements.slice(0, M.MAX_COMPARE_ELEMENTS) : [];
      const elements = [];
      for (let i = 0; i < rawEls.length; i += 1) {
        const rawEl = rawEls[i];
        if (!rawEl || typeof rawEl !== "object") continue;
        const elInput = { ...rawEl };
        delete elInput.imageId; delete elInput.mediaId; delete elInput.mediaKind;
        if (elInput.kind === "image") {
          const pic = resolveLocalPic(elInput, MAX_SINGLE_IMAGE_BYTES);
          if (!pic) continue;
          elInput.imageId = pic.imageId; elInput.mime = pic.mime;
          elInput.naturalWidthPx = pic.naturalWidthPx; elInput.naturalHeightPx = pic.naturalHeightPx;
          delete elInput.imageRef; delete elInput.data; delete elInput.dataBase64;
        }
        if (elInput.fillExt?.kind === "picture") {
          const pic = resolveLocalPic(elInput.fillExt, MAX_SINGLE_IMAGE_BYTES);
          if (pic) elInput.fillExt = { kind: "picture", imageId: pic.imageId, mime: pic.mime };
          else delete elInput.fillExt;
        }
        if (elInput.wordArt?.fill?.kind === "picture") {
          const pic = resolveLocalPic(elInput.wordArt.fill, MAX_SINGLE_IMAGE_BYTES);
          elInput.wordArt = { ...elInput.wordArt };
          if (pic) elInput.wordArt.fill = { kind: "picture", imageId: pic.imageId, mime: pic.mime };
          else delete elInput.wordArt.fill;
        }
        if (elInput.math && typeof elInput.math === "object") {
          elInput.math = { ...elInput.math };
          delete elInput.math.imageId;
          if (typeof elInput.math.imageRef === "string") {
            const pic = resolveLocalPic({ imageRef: elInput.math.imageRef }, MAX_MATH_IMAGE_BYTES);
            delete elInput.math.imageRef;
            if (pic) elInput.math.imageId = pic.imageId;
          }
        }
        const norm = codec?.normalizeSlideElement ? codec.normalizeSlideElement(elInput, aspect, "el-" + (i + 1), orientation) : elInput;
        if (!norm) continue;
        const medId = typeof rawEl.mediaRef === "string" ? medByRef.get(rawEl.mediaRef) : null;
        if (norm.kind === "image" && medId && media.has(medId)) {
          norm.mediaId = medId; norm.mediaKind = media.get(medId).kind;
          usedMedia.add(medId);
        }
        elements.push(norm);
      }
      const transition = codec?.normalizeTransition ? codec.normalizeTransition(slideInput?.transition) : String(slideInput?.transition || "none");
      const hydrated = {
        title: String(slideInput?.title || ""),
        lower: Array.isArray(slideInput?.bullets) ? slideInput.bullets.join("\n") : String(slideInput?.lower || ""),
        notes: typeof slideInput?.notes === "string" ? slideInput.notes : "",
        transition,
        ...(createEmptySlideStyleFields ? createEmptySlideStyleFields() : {}),
        aspect, orientation,
        layout: codec?.normalizeLayout ? codec.normalizeLayout(slideInput?.layout) : String(slideInput?.layout || "titleAndContent"),
        elements,
        ...(slideExt?.hydrate ? slideExt.hydrate({ ...slideInput, transition }, elements) : {}),
        ...(slideExt?.deckFields ? slideExt.deckFields(res) : {}),
      };
      const sound = rawSlide?.transitionSound;
      const soundId = typeof sound?.mediaRef === "string" ? medByRef.get(sound.mediaRef) : null;
      if (soundId && media.get(soundId)?.kind === "audio") {
        const cleanName = [...String(sound?.name ?? "").replace(/[\u0000-\u001f\u007f-\u009f<>"&/\\]/g, "").trim()].slice(0, 64).join("");
        if (cleanName) {
          hydrated.transitionSound = { name: cleanName, mediaId: soundId };
          usedMedia.add(soundId);
        }
      }
      return hydrated;
    });

    for (const id of [...media.keys()]) if (!usedMedia.has(id)) media.delete(id);
    if (slideLists?.hydrateLists) slideLists.hydrateLists(res, slides);
    return { slides, assets: { images, media } };
  }

  function createSlideCompare(deps) {
    const {
      document, invokeIpc, createEmptySlideStyleFields, slideDeckState: deck,
      getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity,
    } = deps;
    const M = host.__CONSORSOFFICE_SLIDE_COMPARE_MERGE__;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const $ = (id) => document.getElementById(id);
    const say = (msg) => { const fb = $("status-command-feedback"); if (fb) fb.textContent = msg; };

    let lastDiff = null;
    let lastCompareAssets = null;
    let selectedIndices = new Set();
    let selectedObjectsBySlide = new Map();
    let requestSeq = 0;

    function hasAnySelection() {
      if (!lastDiff) return false;
      for (const idx of selectedIndices) {
        const entry = lastDiff.entries[idx];
        if (!entry || entry.kind === "unchanged") continue;
        if (entry.kind !== "modified" || !entry.objectDiffs?.length) return true;
        if ((selectedObjectsBySlide.get(idx)?.size || 0) > 0) return true;
      }
      for (const [, set] of selectedObjectsBySlide) if (set.size > 0) return true;
      return false;
    }

    function syncMergeButton() {
      const btn = $("btn-slide-compare-merge");
      if (!btn) return;
      const enabled = hasAnySelection();
      btn.disabled = !enabled;
      btn.classList?.toggle?.("dialog-btn-primary", enabled);
    }

    function renderObjectDiffs(row, entry, idx, slideCb) {
      const diffs = entry.objectDiffs || [];
      if (entry.kind !== "modified" || diffs.length === 0) return;
      const wrap = document.createElement("div");
      wrap.className = "slide-cmp-objs";
      let objSet = selectedObjectsBySlide.get(idx);
      if (!objSet) {
        objSet = new Set();
        selectedObjectsBySlide.set(idx, objSet);
      }
      for (const d of diffs) {
        const lbl = document.createElement("label");
        lbl.className = "slide-cmp-obj";
        const ocb = document.createElement("input");
        ocb.type = "checkbox";
        ocb.checked = objSet.has(d.key);
        ocb.dataset.slideIdx = String(idx);
        ocb.dataset.slideObjKey = d.key;
        ocb.addEventListener("change", () => {
          let curSet = selectedObjectsBySlide.get(idx);
          if (!curSet) {
            curSet = new Set();
            selectedObjectsBySlide.set(idx, curSet);
          }
          if (ocb.checked) curSet.add(d.key);
          else curSet.delete(d.key);
          if (curSet.size === 0) {
            selectedIndices.delete(idx);
            slideCb.checked = false;
            slideCb.indeterminate = false;
          } else {
            selectedIndices.add(idx);
            slideCb.checked = true;
            slideCb.indeterminate = curSet.size < diffs.length;
          }
          syncMergeButton();
        });
        const span = document.createElement("span");
        span.textContent = d.label;
        lbl.appendChild(ocb);
        lbl.appendChild(span);
        wrap.appendChild(lbl);
      }
      row.appendChild(wrap);
    }

    function renderList() {
      const list = $("slide-compare-list");
      if (!list) return;
      list.replaceChildren();
      if (!lastDiff) { syncMergeButton(); return; }
      const onlyChanges = Boolean($("slide-compare-only-changes")?.checked);
      let shown = 0;
      lastDiff.entries.forEach((entry, idx) => {
        if (onlyChanges && entry.kind === "unchanged") return;
        const row = document.createElement("div");
        row.className = "doc-compare-line doc-compare-" + (entry.kind === "modified" ? "added" : entry.kind);
        row.dataset.diffKind = entry.kind;
        if (entry.kind !== "unchanged") {
          const label = document.createElement("label");
          label.className = "dialog-checkbox";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          const diffs = entry.objectDiffs || [];
          const objSet = selectedObjectsBySlide.get(idx);
          if (entry.kind === "modified" && diffs.length > 0 && objSet) {
            cb.checked = objSet.size > 0;
            cb.indeterminate = objSet.size > 0 && objSet.size < diffs.length;
          } else {
            cb.checked = selectedIndices.has(idx);
          }
          cb.dataset.slideMergeIdx = String(idx);
          cb.addEventListener("change", () => {
            if (cb.checked) selectedIndices.add(idx);
            else selectedIndices.delete(idx);
            if (entry.kind === "modified" && diffs.length > 0) {
              let targetSet = selectedObjectsBySlide.get(idx);
              if (!targetSet) {
                targetSet = new Set();
                selectedObjectsBySlide.set(idx, targetSet);
              }
              targetSet.clear();
              if (cb.checked) {
                for (const d of diffs) targetSet.add(d.key);
              }
              cb.indeterminate = false;
              for (const childCb of row.querySelectorAll('input[data-slide-obj-key]')) {
                childCb.checked = cb.checked;
              }
            }
            syncMergeButton();
          });
          const text = document.createElement("span");
          text.textContent = "[" + M.KIND_BADGE[entry.kind] + "] " + entry.label + " — " + entry.details;
          label.appendChild(cb);
          label.appendChild(text);
          row.appendChild(label);
          renderObjectDiffs(row, entry, idx, cb);
        } else {
          row.textContent = "[" + M.KIND_BADGE.unchanged + "] " + entry.label;
        }
        list.appendChild(row);
        shown += 1;
      });
      if (shown === 0) {
        const empty = document.createElement("div");
        empty.className = "doc-compare-line doc-compare-unchanged";
        empty.textContent = onlyChanges ? "변경된 슬라이드가 없습니다." : "비교할 슬라이드가 없습니다.";
        list.appendChild(empty);
      }
      syncMergeButton();
    }

    async function compareBytes(fileName, bytes) {
      const seq = (requestSeq += 1);
      const nameEl = $("slide-compare-filename");
      const summaryEl = $("slide-compare-summary");
      const statusEl = $("slide-compare-status");
      if (nameEl) nameEl.textContent = fileName || "선택 안 함";
      if (summaryEl) summaryEl.textContent = "";
      if (statusEl) statusEl.textContent = "";
      lastDiff = null;
      lastCompareAssets = null;
      selectedIndices = new Set();
      selectedObjectsBySlide = new Map();
      renderList();

      const size = Number(bytes?.byteLength ?? bytes?.length ?? 0);
      if (!Number.isFinite(size) || !(size > 0)) {
        if (statusEl) statusEl.textContent = "빈 파일은 비교할 수 없습니다.";
        return null;
      }
      if (size > M.MAX_COMPARE_FILE_BYTES) {
        if (statusEl) statusEl.textContent = "비교 파일 크기 한도(10 MiB)를 초과했습니다.";
        return null;
      }
      if (typeof invokeIpc !== "function") {
        if (statusEl) statusEl.textContent = "비교 기능을 사용할 수 없습니다.";
        return null;
      }
      const u8 = M.toCompareBytes(bytes);
      if (!u8 || u8.byteLength === 0 || u8.byteLength > M.MAX_COMPARE_FILE_BYTES) {
        if (statusEl) statusEl.textContent = (!u8 || u8.byteLength === 0) ? "빈 파일은 비교할 수 없습니다." : "비교 파일 크기 한도(10 MiB)를 초과했습니다.";
        return null;
      }
      try {
        const sourceBase64 = host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(u8);
        const req = { action: "decode", fileName: String(fileName || "compare.pptx"), sourceBase64 };
        const pwdApi = host.__CONSORSOFFICE_OFFICE_PASSWORD__;
        const dec = pwdApi?.decodeWithPassword
          ? await pwdApi.decodeWithPassword(document, invokeIpc, req)
          : { res: await invokeIpc("convert_document_format", JSON.stringify(req)) };
        if (seq !== requestSeq) return null;
        const res = dec?.res;
        if (res?.status === "CANCELLED") {
          if (statusEl) statusEl.textContent = "비교를 취소했습니다.";
          return null;
        }
        if (res?.status !== "OK" || res.module !== "SLIDE" || !Array.isArray(res.slides)) {
          if (statusEl) statusEl.textContent = "프레젠테이션 파일(.pptx·.ppsx·.odp)만 비교할 수 있습니다.";
          return null;
        }
        if (res.slides.length > M.MAX_COMPARE_SLIDES) {
          if (statusEl) statusEl.textContent = "슬라이드 수 한도(512장)를 초과했습니다.";
          return null;
        }
        const isolated = hydrateIsolatedDeck(res, createEmptySlideStyleFields || (() => ({})), M);
        getPanels()?.syncActiveSlideDomStylesToDeck?.();
        const diff = M.diffDecks(deck, isolated.slides, isolated.assets);
        lastDiff = diff;
        lastCompareAssets = isolated.assets;
        diff.entries.forEach((entry, idx) => {
          if (entry.kind === "unchanged") return;
          selectedIndices.add(idx);
          if (entry.kind === "modified" && entry.objectDiffs?.length > 0) {
            selectedObjectsBySlide.set(idx, new Set(entry.objectDiffs.map((d) => d.key)));
          }
        });
        if (summaryEl) {
          const c = diff.counts;
          summaryEl.textContent = `추가 ${c.added} · 변경 ${c.modified} · 삭제 ${c.removed} · 동일 ${c.unchanged}`;
        }
        renderList();
        return diff;
      } catch (err) {
        if (seq !== requestSeq) return null;
        if (statusEl) statusEl.textContent = err?.message || String(err);
        return null;
      }
    }

    function resetView() {
      lastDiff = null;
      lastCompareAssets = null;
      selectedIndices = new Set();
      selectedObjectsBySlide = new Map();
      const nameEl = $("slide-compare-filename");
      const summaryEl = $("slide-compare-summary");
      const statusEl = $("slide-compare-status");
      const onlyEl = $("slide-compare-only-changes");
      const listEl = $("slide-compare-list");
      if (nameEl) nameEl.textContent = "선택 안 함";
      if (summaryEl) summaryEl.textContent = "";
      if (statusEl) statusEl.textContent = "";
      if (onlyEl) onlyEl.checked = false;
      if (listEl) listEl.replaceChildren();
      syncMergeButton();
    }

    function closeDialog() {
      requestSeq += 1;
      resetView();
      kit.closeDialog(DIALOG);
    }

    function applyMerge() {
      if (!hasAnySelection()) return;
      const { slides: merged, added, modified, removed, changed } = M.applyMergeWithStats(
        deck, lastDiff.entries, selectedIndices, selectedObjectsBySlide,
      );
      if (!changed) {
        const statusEl = $("slide-compare-status");
        if (statusEl) statusEl.textContent = "최소 1장의 슬라이드가 필요합니다.";
        say("최소 1장의 슬라이드가 필요합니다");
        return;
      }
      const { droppedMedia } = M.materializeCompareAssets(merged, lastCompareAssets);
      pushUndoSnapshot(false);
      deck.splice(0, deck.length, ...merged);
      const nextIdx = Math.max(0, Math.min(getActiveSlideIndex(), deck.length - 1));
      getPanels()?.renderSlideDeck?.(nextIdx);
      noteActivity?.();
      closeDialog();
      const mediaNote = droppedMedia > 0 ? ` · 용량 한도 초과 미디어 ${droppedMedia}개 제외` : "";
      say(`슬라이드 결합 완료 (추가 ${added} · 변경 ${modified} · 삭제 ${removed}${mediaNote})`);
    }

    function open() {
      requestSeq += 1;
      resetView();
      kit.openDialog(DIALOG);
      $("btn-slide-compare-pick")?.focus?.();
    }

    function run(act) {
      if (act !== "slide-compare") return false;
      open();
      return true;
    }

    function bind() {
      const bindDialog = () => {
        const dlg = $(DIALOG);
        let fileInput = $("slide-compare-file");
        if (!fileInput && dlg) {
          fileInput = document.createElement("input");
          fileInput.id = "slide-compare-file";
          fileInput.type = "file";
          fileInput.hidden = true;
          fileInput.setAttribute("accept", ".pptx,.ppsx,.odp");
          fileInput.setAttribute("aria-label", "비교할 프레젠테이션 파일 선택");
          dlg.appendChild(fileInput);
        }
        $("btn-slide-compare-pick")?.addEventListener("click", () => {
          if (fileInput) { fileInput.value = ""; fileInput.click(); }
        });
        fileInput?.addEventListener("change", async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          const size = Number(file.size ?? 0);
          if (size > M.MAX_COMPARE_FILE_BYTES) {
            await compareBytes(file.name, { byteLength: size });
            return;
          }
          const seq = (requestSeq += 1);
          try {
            const buf = await file.arrayBuffer();
            if (seq !== requestSeq) return;
            await compareBytes(file.name, new Uint8Array(buf));
          } catch (err) {
            if (seq !== requestSeq) return;
            const statusEl = $("slide-compare-status");
            if (statusEl) statusEl.textContent = err?.message || String(err);
          }
        });
        $("slide-compare-only-changes")?.addEventListener("change", renderList);
        $("btn-slide-compare-merge")?.addEventListener("click", applyMerge);
        dlg?.addEventListener?.("cancel", () => {
          requestSeq += 1;
          resetView();
        });
        dlg?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", closeDialog));
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    const api = {
      bind, run, compareBytes, diffDecks: M.diffDecks, mergeSelectedEntries: M.mergeSelectedEntries, closeAll: closeDialog,
    };
    host.__CONSORSOFFICE_SLIDE_COMPARE__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_COMPARE__ = createSlideCompare;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
