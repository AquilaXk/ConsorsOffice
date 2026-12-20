// 검토 ▸ 비교 ▸ 비교·결합 병합 엔진 (PD-467, PD-489): isolated deck hydration,
// slide/object-level diffing (`id` match then index+kind fallback), selective merge,
// asset materialization, and action-jump remapping.

(function (host) {
  "use strict";

  const MAX_COMPARE_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_COMPARE_SLIDES = 512;
  const MAX_COMPARE_ELEMENTS = 256;
  const STRICT_POS_INT = /^[1-9]\d*$/;
  const KIND_BADGE = Object.freeze({ added: "추가", removed: "삭제", modified: "변경", unchanged: "동일" });
  const EL_KIND_LABEL = Object.freeze({
    shape: "도형", textbox: "텍스트 상자", image: "그림", table: "표", chart: "차트", wordart: "워드아트", math: "수식",
  });
  const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const docImageFpCache = new WeakMap();
  const clipFpCache = new WeakMap();

  function hashString64(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
    }
    return str.length + ":" + (h1 >>> 0).toString(16) + ":" + (h2 >>> 0).toString(16);
  }

  function hashBytes64(bytes) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      h1 = Math.imul(h1 ^ b, 0x01000193);
      h2 = Math.imul(h2 ^ (b + i), 0x85ebca6b);
    }
    return bytes.length + ":" + (h1 >>> 0).toString(16) + ":" + (h2 >>> 0).toString(16);
  }

  function fingerprintBase64(base64, mime) {
    const clean = /\s/.test(base64) ? base64.replace(/\s+/g, "") : base64;
    const normMime = mime === "image/jpeg" ? "image/jpeg" : "image/png";
    return normMime + ":" + hashString64(clean);
  }

  function resolveImageFingerprint(imageId, inlineData, mime, localImages) {
    if (typeof imageId === "string" && imageId) {
      const local = localImages?.get?.(imageId);
      if (local) return local.fingerprint;
      const docEntry = host.__CONSORSOFFICE_SHEET_UTILS__?.getDocImage?.(imageId);
      if (docEntry?.base64) {
        let fp = docImageFpCache.get(docEntry);
        if (!fp) {
          const isJpeg = docEntry.format === "jpg" || docEntry.format === "jpeg";
          fp = fingerprintBase64(docEntry.base64, isJpeg ? "image/jpeg" : "image/png");
          docImageFpCache.set(docEntry, fp);
        }
        return fp;
      }
    }
    if (typeof inlineData === "string" && inlineData.length > 0) return fingerprintBase64(inlineData, mime);
    return "id:" + String(imageId || "");
  }

  function resolveMediaFingerprint(mediaId, localMedia) {
    if (typeof mediaId !== "string" || !mediaId) return "";
    const local = localMedia?.get?.(mediaId);
    if (local) return local.fingerprint;
    const clip = host.__CONSORSOFFICE_SLIDE_MEDIA__?.clipOf?.(mediaId);
    if (clip?.bytes) {
      let fp = clipFpCache.get(clip);
      if (!fp) {
        fp = clip.ext + ":" + hashBytes64(clip.bytes);
        clipFpCache.set(clip, fp);
      }
      return fp;
    }
    return "id:" + mediaId;
  }

  function stableSerialize(val) {
    if (val === null || val === undefined) return "";
    if (typeof val !== "object") return JSON.stringify(val);
    if (Array.isArray(val)) return "[" + val.map(stableSerialize).join(",") + "]";
    const keys = Object.keys(val).filter((k) => val[k] !== undefined).sort(cmpStr);
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableSerialize(val[k])).join(",") + "}";
  }

  function fillExtFingerprint(fillExt, localImages) {
    if (!fillExt || typeof fillExt !== "object") return "";
    if (fillExt.kind === "picture") {
      return "picture:" + resolveImageFingerprint(fillExt.imageId, fillExt.dataBase64 || fillExt.data, fillExt.mime, localImages);
    }
    return [fillExt.kind || "", fillExt.from || "", fillExt.to || "", fillExt.angleDeg ?? ""].join(",");
  }

  function wordArtFingerprint(art, localImages) {
    if (!art || typeof art !== "object") return "";
    const copy = { ...art };
    if (copy.fill) copy.fill = fillExtFingerprint(copy.fill, localImages);
    return stableSerialize(copy);
  }

  function elementFingerprint(el, localImages, localMedia) {
    if (!el || typeof el !== "object") return "";
    const parts = [
      el.kind || "", el.shapeType || "", el.name || "", String(el.text ?? "").trim(),
      Math.round(el.x || 0), Math.round(el.y || 0), Math.round(el.w || 0), Math.round(el.h || 0), Math.round(el.rot || 0),
      el.flipH ? "1" : "0", el.flipV ? "1" : "0", el.hidden ? "1" : "0",
      el.fill || "", el.stroke || "", el.strokeWidthPt ?? "", el.color || "", el.dash || "", el.fontSizePt ?? "",
      el.bold ? "1" : "0", el.italic ? "1" : "0", el.underline ? "1" : "0", el.strike ? "1" : "0",
      el.spc ?? "", el.align || "", el.font || "", el.eastFont || "", el.textDir || "", el.textAnchor || "",
      el.textCols ? stableSerialize(el.textCols) : "", el.role || "", el.para ? stableSerialize(el.para) : "",
      Array.isArray(el.paragraphs) && el.paragraphs.length > 0 ? stableSerialize(el.paragraphs) : "",
      el.outline ? (el.outline.color || "") + ":" + (el.outline.widthPt ?? "") : "",
      el.shadow ? [el.shadow.color || "", el.shadow.alphaPct ?? "", el.shadow.blurPt ?? "", el.shadow.distPt ?? "", el.shadow.angleDeg ?? ""].join(",") : "",
      fillExtFingerprint(el.fillExt, localImages), wordArtFingerprint(el.wordArt, localImages),
      el.math?.omml || "", el.actionClick || "", el.actionHover || "",
    ];
    if (el.kind === "table" && Array.isArray(el.rows)) {
      const merges = Array.isArray(el.merges) && el.merges.length > 0
        ? el.merges.map((m) => [m.row, m.col, m.rowSpan, m.colSpan].join(",")).sort(cmpStr).join(";")
        : "";
      parts.push("tbl:" + (el.headerRow ? "1" : "0") + ":" + merges + ":" + el.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")).join("\u001f") : "")).join("\u001e"));
    } else if (el.kind === "chart") {
      const cats = Array.isArray(el.categories) ? el.categories.join("\u001f") : "";
      const ser = Array.isArray(el.series) ? el.series.map((s) => (s?.name || "") + "=" + (Array.isArray(s?.values) ? s.values.join(",") : "")).join("\u001e") : "";
      parts.push("chart:" + (el.chartType || "") + ":" + (el.title || "") + ":" + (el.legend || "") + ":" + cats + ":" + ser);
    } else if (el.kind === "image") {
      const imgFp = resolveImageFingerprint(el.imageId, el.data || el.dataBase64, el.mime, localImages);
      const crop = el.crop ? [el.crop.left || 0, el.crop.top || 0, el.crop.right || 0, el.crop.bottom || 0].join(",") : "";
      const pad = Array.isArray(el.srcPad) ? el.srcPad.join(",") : "";
      const media = (el.mediaKind || "") + ":" + resolveMediaFingerprint(el.mediaId, localMedia);
      const mopts = el.mediaOpts ? stableSerialize(el.mediaOpts) : "";
      const dims = imgFp.startsWith("id:") ? (el.naturalWidthPx || 0) + "x" + (el.naturalHeightPx || 0) : "";
      parts.push(["img", el.alt || "", dims, imgFp, crop, pad, media, mopts].join("\u001f"));
    }
    return parts.join("\u0000");
  }

  function backgroundFingerprint(bg, localImages) {
    if (!bg || typeof bg !== "object") return "";
    if (bg.kind === "solid") return "solid:" + (bg.color || "");
    if (bg.kind === "gradient") return "grad:" + (bg.from || "") + ":" + (bg.to || "") + ":" + (bg.angleDeg ?? 0);
    if (bg.kind === "picture") return "pic:" + resolveImageFingerprint(bg.imageId || bg.imageRef, bg.dataBase64 || bg.data, bg.mime, localImages);
    return "";
  }

  function footerFingerprint(f) {
    if (!f || typeof f !== "object") return "";
    return [f.number ? "1" : "0", f.text || "", f.date?.kind || "", f.date?.text || ""].join(":");
  }

  function commentsFingerprint(cs) {
    if (!Array.isArray(cs) || cs.length === 0) return "";
    return cs.map((c) => [c?.author || "", c?.text || ""].join(":")).join("|");
  }

  function transitionFingerprint(slide, localMedia) {
    const snd = slide?.transitionSound;
    const sndFp = snd ? (snd.name || "") + ":" + resolveMediaFingerprint(snd.mediaId, localMedia) : "";
    return [
      String(slide?.transition || "none"), slide?.transitionDir || "", slide?.transitionMs ?? "",
      slide?.advanceAfterMs ?? "", slide?.noClickAdvance ? "1" : "0", sndFp,
    ].join(":");
  }

  function slideTextOf(slide, localImages, localMedia) {
    const elements = Array.isArray(slide?.elements) ? slide.elements : [];
    return {
      title: String(slide?.title ?? "").trim(),
      lower: String(slide?.lower ?? "").trim(),
      notes: String(slide?.notes ?? "").trim(),
      layout: String(slide?.layout || "titleAndContent"),
      transition: transitionFingerprint(slide, localMedia),
      hidden: Boolean(slide?.hidden),
      background: backgroundFingerprint(slide?.background, localImages),
      footer: footerFingerprint(slide?.footer),
      comments: commentsFingerprint(slide?.comments),
      groups: Array.isArray(slide?.groups) && slide.groups.length > 0 ? stableSerialize(slide.groups) : "",
      anims: Array.isArray(slide?.anims) && slide.anims.length > 0 ? stableSerialize(slide.anims) : "",
      bulletLevels: Array.isArray(slide?.bulletLevels) && slide.bulletLevels.some((l) => l > 0) ? stableSerialize(slide.bulletLevels) : "",
      elCount: elements.length,
      elSummary: elements.map((el) => elementFingerprint(el, localImages, localMedia)).join("\u0001"),
    };
  }

  function slideLabel(slide, idx) {
    const t = String(slide?.title ?? "").trim();
    return (idx + 1) + "번 슬라이드" + (t ? ": " + t.slice(0, 48) : "");
  }

  function describeDiff(cur, tgt) {
    const parts = [];
    if (cur.title !== tgt.title) parts.push("제목");
    if (cur.lower !== tgt.lower || cur.bulletLevels !== tgt.bulletLevels) parts.push("본문");
    if (cur.notes !== tgt.notes) parts.push("발표자 노트");
    if (cur.layout !== tgt.layout) parts.push("레이아웃");
    if (cur.transition !== tgt.transition) parts.push("전환");
    if (cur.background !== tgt.background) parts.push("배경");
    if (cur.hidden !== tgt.hidden) parts.push("숨김");
    if (cur.footer !== tgt.footer) parts.push("바닥글");
    if (cur.comments !== tgt.comments) parts.push("메모");
    if (cur.groups !== tgt.groups) parts.push("그룹");
    if (cur.anims !== tgt.anims) parts.push("애니메이션");
    if (cur.elCount !== tgt.elCount || cur.elSummary !== tgt.elSummary) parts.push("개체(" + cur.elCount + "/" + tgt.elCount + ")");
    return parts;
  }

  function snippetOf(el) {
    return String(el?.text ?? el?.title ?? el?.alt ?? el?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  }

  function objectSummaryLabel(verb, curEl, tgtEl) {
    const kind = tgtEl?.kind || curEl?.kind || "shape";
    const kindName = EL_KIND_LABEL[kind] || kind;
    const idTag = tgtEl?.id || curEl?.id ? " [" + (tgtEl?.id || curEl?.id) + "]" : "";
    const oldText = snippetOf(curEl);
    const newText = snippetOf(tgtEl);
    let textNote = "";
    if (curEl && tgtEl) textNote = oldText && oldText !== newText ? `: ${oldText} → ${newText || "(없음)"}` : (newText ? `: ${newText}` : "");
    else if (tgtEl && newText) textNote = `: ${newText}`;
    else if (curEl && oldText) textNote = `: ${oldText}`;
    return `[${verb}] ${kindName}${idTag}${textNote}`;
  }

  function buildObjectDiffs(curSlide, tgtSlide, curInfo, tgtInfo, tgtImgs, tgtMedia) {
    const diffs = [];
    if (curInfo.title !== tgtInfo.title) {
      diffs.push({ key: "prop:title", op: "modified", kind: "title", label: `[변경] 제목: ${curInfo.title || "(없음)"} → ${tgtInfo.title || "(없음)"}` });
    }
    if (curInfo.lower !== tgtInfo.lower || curInfo.bulletLevels !== tgtInfo.bulletLevels) {
      diffs.push({ key: "prop:body", op: "modified", kind: "body", label: "[변경] 본문 텍스트" });
    }
    if (curInfo.notes !== tgtInfo.notes) {
      diffs.push({ key: "prop:notes", op: "modified", kind: "notes", label: "[변경] 발표자 노트" });
    }
    const metaChanged = [];
    if (curInfo.layout !== tgtInfo.layout) metaChanged.push("레이아웃");
    if (curInfo.transition !== tgtInfo.transition) metaChanged.push("전환");
    if (curInfo.background !== tgtInfo.background) metaChanged.push("배경");
    if (curInfo.hidden !== tgtInfo.hidden) metaChanged.push("숨김");
    if (curInfo.footer !== tgtInfo.footer) metaChanged.push("바닥글");
    if (curInfo.comments !== tgtInfo.comments) metaChanged.push("메모");
    if (curInfo.groups !== tgtInfo.groups) metaChanged.push("그룹");
    if (curInfo.anims !== tgtInfo.anims) metaChanged.push("애니메이션");
    if (metaChanged.length > 0) {
      diffs.push({ key: "prop:slideMeta", op: "modified", kind: "slideMeta", label: "[변경] 슬라이드 속성(" + metaChanged.join("/") + ")" });
    }

    const curEls = Array.isArray(curSlide?.elements) ? curSlide.elements : [];
    const tgtEls = Array.isArray(tgtSlide?.elements) ? tgtSlide.elements : [];
    const matchedCur = new Set();
    const matchedTgt = new Set();
    const pairs = [];
    const curById = new Map();
    curEls.forEach((el, i) => {
      if (typeof el?.id === "string" && el.id && !curById.has(el.id)) curById.set(el.id, i);
    });
    tgtEls.forEach((el, j) => {
      if (typeof el?.id !== "string" || !el.id) return;
      const i = curById.get(el.id);
      if (i !== undefined && !matchedCur.has(i)) {
        matchedCur.add(i);
        matchedTgt.add(j);
        pairs.push({ curIdx: i, tgtIdx: j });
      }
    });
    tgtEls.forEach((el, j) => {
      if (matchedTgt.has(j)) return;
      const k = el?.kind || "";
      if (j < curEls.length && !matchedCur.has(j) && (curEls[j]?.kind || "") === k) {
        matchedCur.add(j);
        matchedTgt.add(j);
        pairs.push({ curIdx: j, tgtIdx: j });
        return;
      }
      for (let i = 0; i < curEls.length; i += 1) {
        if (!matchedCur.has(i) && (curEls[i]?.kind || "") === k) {
          matchedCur.add(i);
          matchedTgt.add(j);
          pairs.push({ curIdx: i, tgtIdx: j });
          break;
        }
      }
    });

    for (const { curIdx, tgtIdx } of pairs) {
      if (elementFingerprint(curEls[curIdx], null, null) !== elementFingerprint(tgtEls[tgtIdx], tgtImgs, tgtMedia)) {
        const tag = tgtEls[tgtIdx]?.id || curEls[curIdx]?.id || "i" + tgtIdx;
        diffs.push({
          key: `el:mod:${tag}:${curIdx}`,
          op: "modified",
          kind: tgtEls[tgtIdx]?.kind || "shape",
          curIdx,
          tgtIdx,
          label: objectSummaryLabel("변경", curEls[curIdx], tgtEls[tgtIdx]),
        });
      }
    }
    tgtEls.forEach((el, j) => {
      if (matchedTgt.has(j)) return;
      const tag = el?.id || "i" + j;
      diffs.push({ key: `el:add:${tag}:${j}`, op: "added", kind: el?.kind || "shape", curIdx: -1, tgtIdx: j, label: objectSummaryLabel("추가", null, el) });
    });
    curEls.forEach((el, i) => {
      if (matchedCur.has(i)) return;
      const tag = el?.id || "i" + i;
      diffs.push({ key: `el:del:${tag}:${i}`, op: "removed", kind: el?.kind || "shape", curIdx: i, tgtIdx: -1, label: objectSummaryLabel("삭제", el, null) });
    });
    return diffs;
  }

  function diffDecks(currentDeck, targetDeck, targetAssets = null) {
    const curList = Array.isArray(currentDeck) ? currentDeck.slice(0, MAX_COMPARE_SLIDES) : [];
    const tgtList = Array.isArray(targetDeck) ? targetDeck.slice(0, MAX_COMPARE_SLIDES) : [];
    const maxLen = Math.max(curList.length, tgtList.length);
    const entries = [];
    const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
    const tgtImgs = targetAssets?.images || null;
    const tgtMedia = targetAssets?.media || null;

    for (let i = 0; i < maxLen; i += 1) {
      const hasCur = i < curList.length;
      const hasTgt = i < tgtList.length;
      if (hasCur && hasTgt) {
        const curInfo = slideTextOf(curList[i], null, null);
        const tgtInfo = slideTextOf(tgtList[i], tgtImgs, tgtMedia);
        const changedFields = describeDiff(curInfo, tgtInfo);
        const kind = changedFields.length > 0 ? "modified" : "unchanged";
        counts[kind] += 1;
        const objectDiffs = kind === "modified" ? buildObjectDiffs(curList[i], tgtList[i], curInfo, tgtInfo, tgtImgs, tgtMedia) : [];
        entries.push({
          kind, currentIndex: i, targetIndex: i,
          label: slideLabel(tgtList[i], i),
          details: changedFields.length > 0 ? changedFields.join(", ") + " 변경" : "변경 없음",
          targetSlide: tgtList[i],
          objectDiffs,
        });
      } else if (hasTgt) {
        counts.added += 1;
        entries.push({ kind: "added", currentIndex: -1, targetIndex: i, label: slideLabel(tgtList[i], i), details: "새 슬라이드", targetSlide: tgtList[i], objectDiffs: [] });
      } else {
        counts.removed += 1;
        entries.push({ kind: "removed", currentIndex: i, targetIndex: -1, label: slideLabel(curList[i], i), details: "비교 파일에 없음", targetSlide: null, objectDiffs: [] });
      }
    }
    return { entries, counts };
  }

  function materializeCompareAssets(slides, assets) {
    if (!assets || (assets.images.size === 0 && assets.media.size === 0)) return { droppedMedia: 0 };
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const slideMedia = host.__CONSORSOFFICE_SLIDE_MEDIA__;
    const slideExt = host.__CONSORSOFFICE_SLIDE_EXT__;
    const imgMap = new Map();
    const medMap = new Map();
    const maxTotalMedia = slideMedia?.MAX_TOTAL_BYTES || 10 * 1024 * 1024;
    let totalMediaBytes = slideMedia?.deckBytes ? slideMedia.deckBytes(slides) : 0;
    let droppedMedia = 0;

    function commitImg(localId) {
      if (typeof localId !== "string" || !assets.images.has(localId)) return localId;
      if (imgMap.has(localId)) return imgMap.get(localId);
      const entry = assets.images.get(localId);
      const globalId = utils?.registerDocImage ? utils.registerDocImage(entry.base64, entry.format) : "";
      imgMap.set(localId, globalId);
      return globalId;
    }

    function commitMed(localId) {
      if (typeof localId !== "string" || !assets.media.has(localId)) return localId;
      if (medMap.has(localId)) return medMap.get(localId);
      const entry = assets.media.get(localId);
      if (!slideMedia?.register || totalMediaBytes + entry.bytes.length > maxTotalMedia) {
        medMap.set(localId, null);
        return null;
      }
      const globalId = slideMedia.register(entry.bytes, entry.ext) || null;
      if (globalId) totalMediaBytes += entry.bytes.length;
      medMap.set(localId, globalId);
      return globalId;
    }

    for (const slide of slides) {
      if (slide.background?.kind === "picture" && assets.images.has(slide.background.imageId)) {
        const id = commitImg(slide.background.imageId);
        if (id) slide.background.imageId = id;
        else slide.background = null;
      }
      let removedEl = false;
      const keptEls = [];
      for (const el of slide.elements || []) {
        if (el.kind === "image" && assets.images.has(el.imageId)) {
          const id = commitImg(el.imageId);
          if (!id) { removedEl = true; continue; }
          el.imageId = id;
        }
        if (el.fillExt?.kind === "picture" && assets.images.has(el.fillExt.imageId)) {
          const id = commitImg(el.fillExt.imageId);
          if (id) el.fillExt.imageId = id;
          else delete el.fillExt;
        }
        if (el.wordArt?.fill?.kind === "picture" && assets.images.has(el.wordArt.fill.imageId)) {
          const id = commitImg(el.wordArt.fill.imageId);
          if (id) el.wordArt.fill.imageId = id;
          else delete el.wordArt.fill;
        }
        if (el.math?.imageId && assets.images.has(el.math.imageId)) {
          const id = commitImg(el.math.imageId);
          if (id) el.math.imageId = id;
          else delete el.math.imageId;
        }
        if (el.mediaId && assets.media.has(el.mediaId)) {
          const id = commitMed(el.mediaId);
          if (id) el.mediaId = id;
          else { delete el.mediaId; delete el.mediaKind; delete el.mediaOpts; droppedMedia += 1; }
        }
        keptEls.push(el);
      }
      if (removedEl) { slide.elements = keptEls; slideExt?.prune?.(slide); }
      if (slide.transitionSound?.mediaId && assets.media.has(slide.transitionSound.mediaId)) {
        const id = commitMed(slide.transitionSound.mediaId);
        if (id) slide.transitionSound.mediaId = id;
        else { delete slide.transitionSound; droppedMedia += 1; }
      }
    }
    return { droppedMedia };
  }

  function remapSlideActionJumps(slide, indexMap) {
    for (const el of slide?.elements || []) {
      if (!el || typeof el !== "object") continue;
      for (const key of ["actionClick", "actionHover"]) {
        const wire = el[key];
        if (typeof wire !== "string" || !wire.startsWith("slide:")) continue;
        const suffix = wire.slice(6);
        const now = STRICT_POS_INT.test(suffix) ? indexMap.get(Number(suffix) - 1) : undefined;
        if (now === undefined) delete el[key];
        else el[key] = `slide:${now + 1}`;
      }
    }
  }

  const DECK_LEVEL_KEYS = [
    "showLoop", "manualAdvance", "colorScheme", "guides", "showGuides",
    "viewProps", "properties", "fontScheme", "masterDefaults", "masterElements", "handoutFooter", "handoutMaster", "notesMaster",
  ];

  function applyDeckMeta(slides, baseSlide, hasShows, showsSnapshot) {
    if (!baseSlide || slides.length === 0) return;
    const aspect = baseSlide.aspect || "16:9";
    const orientation = baseSlide.orientation === "portrait" ? "portrait" : "landscape";
    const deckWire = host.__CONSORSOFFICE_SLIDE_EXT__?.deckWire?.(baseSlide) || {};
    for (const s of slides) {
      s.aspect = aspect; s.orientation = orientation;
      for (const k of DECK_LEVEL_KEYS) {
        if (Object.hasOwn(deckWire, k)) s[k] = structuredClone(deckWire[k]);
        else delete s[k];
      }
      if (hasShows) s.shows = structuredClone(showsSnapshot);
      else delete s.shows;
    }
  }

  function pruneShowsForDeck(rawShows, slides) {
    if (!Array.isArray(rawShows) || rawShows.length === 0) return [];
    const live = new Set(slides.map((s) => s?.uid).filter(Boolean));
    const lists = host.__CONSORSOFFICE_SLIDE_LISTS__;
    if (lists?.normalizeShows) return lists.normalizeShows(rawShows, live);
    return rawShows.flatMap((show) => {
      const uids = (Array.isArray(show?.uids) ? show.uids : []).filter((u) => live.has(u));
      return uids.length > 0 ? [{ name: String(show?.name || ""), uids }] : [];
    });
  }

  function mergePartialSlide(curSlide, tgtSlide, objectDiffs, pickedKeys) {
    const clone = structuredClone(curSlide);
    const tgtEls = Array.isArray(tgtSlide.elements) ? tgtSlide.elements : [];
    const curEls = Array.isArray(clone.elements) ? clone.elements : [];
    const replacements = new Map();
    const deletions = new Set();
    const additions = [];
    const fromTargetEls = [];
    const fromCurrentEls = [];
    for (const d of objectDiffs) {
      if (!pickedKeys.has(d.key)) continue;
      if (d.key === "prop:title") clone.title = tgtSlide.title;
      else if (d.key === "prop:body") {
        clone.lower = tgtSlide.lower;
        if (Array.isArray(tgtSlide.bulletLevels)) clone.bulletLevels = structuredClone(tgtSlide.bulletLevels);
        else delete clone.bulletLevels;
      } else if (d.key === "prop:notes") clone.notes = tgtSlide.notes;
      else if (d.key === "prop:slideMeta") {
        for (const k of ["layout", "transition", "transitionDir", "transitionMs", "advanceAfterMs", "noClickAdvance", "transitionSound", "hidden", "background", "footer", "comments", "groups", "anims"]) {
          if (Object.hasOwn(tgtSlide, k)) clone[k] = structuredClone(tgtSlide[k]);
          else delete clone[k];
        }
      } else if (d.op === "modified" && d.curIdx >= 0 && d.tgtIdx >= 0 && tgtEls[d.tgtIdx]) {
        const elCopy = structuredClone(tgtEls[d.tgtIdx]);
        replacements.set(d.curIdx, elCopy);
        fromTargetEls.push(elCopy);
      } else if (d.op === "removed" && d.curIdx >= 0) {
        deletions.add(d.curIdx);
      } else if (d.op === "added" && d.tgtIdx >= 0 && tgtEls[d.tgtIdx] && curEls.length + additions.length < MAX_COMPARE_ELEMENTS) {
        const elCopy = structuredClone(tgtEls[d.tgtIdx]);
        additions.push(elCopy);
        fromTargetEls.push(elCopy);
      }
    }
    const kept = [];
    curEls.forEach((el, curIdx) => {
      if (deletions.has(curIdx)) return;
      if (replacements.has(curIdx)) kept.push(replacements.get(curIdx));
      else { kept.push(el); fromCurrentEls.push(el); }
    });
    clone.elements = kept.concat(additions);
    host.__CONSORSOFFICE_SLIDE_EXT__?.prune?.(clone);
    return { slide: clone, fromCurrentEls, fromTargetEls };
  }

  function applyMergeWithStats(currentDeck, entries, selectedIndices, selectedObjectsBySlide = null) {
    const src = Array.isArray(currentDeck) ? currentDeck : [];
    const baseSlide = src[0] ? structuredClone(src[0]) : null;
    const next = structuredClone(src);
    const lists = host.__CONSORSOFFICE_SLIDE_LISTS__;
    const rawShows = next.find((s) => Array.isArray(s?.shows) && s.shows.length > 0)?.shows || [];
    const slots = next.map((slide, i) => ({ slide, source: "current", curIndex: i, tgtIndex: -1, partialCur: null, partialTgt: null }));
    const usedUids = new Set(next.map((s) => s?.uid).filter(Boolean));
    const removedSet = new Set();
    const toAdd = [];
    let modified = 0;

    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (!entry) continue;
      if (entry.currentIndex >= 0 && entry.currentIndex < slots.length && entry.targetIndex >= 0) slots[entry.currentIndex].tgtIndex = entry.targetIndex;
      const objKeys = selectedObjectsBySlide?.get?.(idx);
      const isSelected = selectedIndices.has(idx) || Boolean(objKeys && objKeys.size > 0);
      if (!isSelected) continue;
      if (entry.kind === "modified" && entry.currentIndex >= 0 && entry.currentIndex < slots.length && entry.targetSlide) {
        const objDiffs = Array.isArray(entry.objectDiffs) ? entry.objectDiffs : [];
        const partialMode = objDiffs.length > 0 && objKeys && objKeys.size < objDiffs.length;
        if (partialMode && objKeys.size === 0) continue;
        if (partialMode) {
          const merged = mergePartialSlide(slots[entry.currentIndex].slide, entry.targetSlide, objDiffs, objKeys);
          slots[entry.currentIndex].slide = merged.slide;
          slots[entry.currentIndex].source = "partial";
          slots[entry.currentIndex].partialCur = merged.fromCurrentEls;
          slots[entry.currentIndex].partialTgt = merged.fromTargetEls;
        } else {
          const prevUid = slots[entry.currentIndex].slide?.uid;
          const prevSection = slots[entry.currentIndex].slide?.section;
          const clone = structuredClone(entry.targetSlide);
          if (prevUid) clone.uid = prevUid;
          else if (!clone.uid || usedUids.has(clone.uid)) clone.uid = lists?.newUid?.() || ("sl-" + Date.now() + "-" + idx);
          usedUids.add(clone.uid);
          if (prevSection && !clone.section) clone.section = prevSection;
          slots[entry.currentIndex].slide = clone;
          slots[entry.currentIndex].source = "target";
        }
        modified += 1;
      } else if (entry.kind === "removed" && entry.currentIndex >= 0 && entry.currentIndex < slots.length) {
        removedSet.add(entry.currentIndex);
      } else if (entry.kind === "added" && entry.targetSlide) {
        const clone = structuredClone(entry.targetSlide);
        if (!clone.uid || usedUids.has(clone.uid)) clone.uid = lists?.newUid?.() || ("sl-" + Date.now() + "-" + toAdd.length);
        usedUids.add(clone.uid);
        toAdd.push({ slide: clone, source: "target", curIndex: -1, tgtIndex: entry.targetIndex });
      }
    }
    const toRemove = [...removedSet].sort((a, b) => b - a);
    let removed = 0;
    for (const pos of toRemove) {
      if (slots.length + toAdd.length <= 1) break;
      const marker = slots[pos]?.slide?.section;
      slots.splice(pos, 1);
      const successor = slots[pos]?.slide || toAdd[0]?.slide;
      if (marker && successor && !successor.section) successor.section = marker;
      removed += 1;
    }
    let added = 0;
    for (const item of toAdd) {
      if (slots.length >= MAX_COMPARE_SLIDES) break;
      slots.push(item);
      added += 1;
    }
    const curIndexToNew = new Map();
    const tgtIndexToNew = new Map();
    slots.forEach((slot, newIdx) => {
      if (slot.curIndex >= 0) curIndexToNew.set(slot.curIndex, newIdx);
      if (slot.tgtIndex >= 0) tgtIndexToNew.set(slot.tgtIndex, newIdx);
    });
    for (const slot of slots) {
      if (slot.source === "partial") {
        remapSlideActionJumps({ elements: slot.partialCur }, curIndexToNew);
        remapSlideActionJumps({ elements: slot.partialTgt }, tgtIndexToNew);
      } else {
        remapSlideActionJumps(slot.slide, slot.source === "target" ? tgtIndexToNew : curIndexToNew);
      }
    }
    const slides = slots.map((slot) => slot.slide);
    if (lists?.normalizeSections && slides.some((s) => s?.section)) lists.normalizeSections(slides);
    const prunedShows = pruneShowsForDeck(rawShows, slides);
    applyDeckMeta(slides, baseSlide, prunedShows.length > 0, prunedShows);
    return { slides, added, modified, removed, changed: added > 0 || modified > 0 || removed > 0 };
  }

  function toCompareBytes(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (Array.isArray(bytes)) return Uint8Array.from(bytes);
    return null;
  }

  function mergeSelectedEntries(currentDeck, entries, selectedIndices, selectedObjectsBySlide = null) {
    return applyMergeWithStats(currentDeck, entries, selectedIndices, selectedObjectsBySlide).slides;
  }

  host.__CONSORSOFFICE_SLIDE_COMPARE_MERGE__ = {
    KIND_BADGE,
    MAX_COMPARE_FILE_BYTES,
    MAX_COMPARE_SLIDES,
    MAX_COMPARE_ELEMENTS,
    fingerprintBase64,
    hashBytes64,
    diffDecks,
    materializeCompareAssets,
    mergeSelectedEntries,
    applyMergeWithStats,
    toCompareBytes,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
