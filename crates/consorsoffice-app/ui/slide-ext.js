(function (host) {
  "use strict";

  // Slide-level state of a slide (PD-394): the hidden flag, background fill, header/footer fields,
  // groups and animations. They sit on the slide object next to `title`, `notes` and `elements`
  // (`hidden`, `background`, `footer`, `groups`, `anims`), under the names the wire format uses.
  // This module normalizes and prunes them, turns them to and from the wire form and paints the
  // background and footer fields onto a stage or a show frame.
  const CLASS_EFFECTS = Object.freeze({
    entrance: ["appear", "fade", "fly", "wipe", "zoom", "shape", "wheel", "split", "float", "blinds", "swivel", "checkerboard", "randomBar", "wedge", "bounce", "growAndTurn"],
    emphasis: ["spin", "growShrink", "pulse", "lineColor", "teeter", "transparency", "fillColor", "fontColor", "lighten", "darken"],
    exit: ["appear", "fade", "fly", "wipe", "zoom", "shape", "wheel", "split", "float", "blinds", "swivel", "checkerboard", "randomBar", "wedge", "bounce", "growAndTurn"],
    path: ["motionPath"],
  });
  const COLOR_EFFECTS = new Set(["lineColor", "fillColor", "fontColor"]);
  const HANDOUT_COUNTS = new Set([1, 2, 3, 4, 6, 9]);
  // The effect option of PD-455 (`option` of the wire form): the shape of a 도형 (원, 상자, 마름모, 더하기), the spokes of a 바퀴 and the way
  // a 분할 opens (가로 안쪽, 가로 바깥쪽, 세로 안쪽, 세로 바깥쪽). The other effects take none (0); a value outside the list is the default.
  const EFFECT_OPTIONS = Object.freeze({ shape: [0, 1, 2, 3], wheel: [1, 2, 3, 4, 8], split: [0, 1, 2, 3] });
  const defaultOption = (cls, effect) => (effect === "wheel" ? 4 : effect === "split" ? (cls === "exit" ? 3 : 2) : 0);
  const optionOf = (cls, effect, raw) => (Object.hasOwn(EFFECT_OPTIONS, effect) ? (EFFECT_OPTIONS[effect].includes(raw) ? raw : defaultOption(cls, effect)) : 0);
  // The motion path of an animation (PD-408), in the canonical text the file engine keeps (`canonical_motion_path`): `M x y`, then `L x y`
  // and `C x1 y1 x2 y2 x y` segments, `Z`, and a last `E`; fractions of the slide size, at most 256 commands and 8,192 characters.
  const MAX_PATH_COMMANDS = 256;
  const MAX_PATH_CHARS = 8192;
  const MAX_PATH_COORD = 20;
  const PATH_ARGS = Object.freeze({ M: 2, L: 2, C: 6, Z: 0 });
  function canonicalPath(raw) {
    if (typeof raw !== "string" || raw.length > MAX_PATH_CHARS) return null;
    const tokens = raw.trim().split(/\s+/);
    const out = [];
    let commands = 0, i = 0;
    for (; i < tokens.length && tokens[i] !== "E"; i += 1) {
      const cmd = tokens[i];
      if (!Object.hasOwn(PATH_ARGS, cmd)) return null;
      commands += 1;
      if (commands > MAX_PATH_COMMANDS || (commands === 1 && cmd !== "M")) return null;
      const args = [];
      for (let k = 0; k < PATH_ARGS[cmd]; k += 1) {
        const text = tokens[i + 1 + k];
        const v = /^-?\d+(?:\.\d+)?$/.test(text ?? "") ? Number(text) : NaN;
        if (!Number.isFinite(v) || Math.abs(v) > MAX_PATH_COORD) return null;
        args.push(Math.round(v * 1e6) / 1e6 + 0);
      }
      i += PATH_ARGS[cmd];
      out.push([cmd, ...args].join(" "));
    }
    // Nothing may follow the `E`.
    return commands > 0 && (i === tokens.length || i === tokens.length - 1) ? out.join(" ") + " E" : null;
  }
  const STARTS = new Set(["onClick", "withPrevious", "afterPrevious"]);
  const DIRECTIONS = new Set(["left", "right", "top", "bottom"]);
  const SHAPE_DIRECTIONS = new Set(["in", "out"]);
  const MAX_ANIM_MS = 60000;
  const MAX_ANIMS = 256;
  const MAX_ADVANCE_MS = 86400000; // the file engine's limit: one day
  const MAX_TRANSITION_MS = 60000; // the file engine's limit for the run time of a transition (PD-443)
  // The transition effects by the side each takes, matching the file engine (`SlideTransition::has_side`/`has_lr`/`has_axis`).
  const TRANSITION_SIDE = new Set(["push", "wipe", "cover", "pull", "cube", "rotate", "vortex", "pan", "orbit", "glitter"]);
  const TRANSITION_AXIS = new Set(["split", "randomBar", "blinds", "checker", "comb", "doors", "window"]);
  const TRANSITION_LR_ONLY = new Set(["flip", "gallery", "reveal", "switch", "ferris", "conveyor"]);
  const TRANSITION_NO_DIRECTION = new Set([
    "none", "fade", "zoom", "clock", "wedge", "shape", "dissolve", "newsflash", "ripple", "honeycomb", "flash",
    "cut", "random", "shred", "flythrough", "warp", "wheelReverse",
    "fallOver", "drape", "curtains", "wind", "prestige", "fracture", "crush", "peelOff", "pageCurl", "airplane", "origami", "morph",
  ]);
  const TRANSITION_SOUND_PRESETS = new Set(["chime", "applause", "click", "laser", "whoosh", "drumroll", "camera"]);
  const TRANSITION_KINDS = new Set([...TRANSITION_SIDE, ...TRANSITION_AXIS, ...TRANSITION_LR_ONLY, ...TRANSITION_NO_DIRECTION]);
  const transitionKind = (raw) => (TRANSITION_KINDS.has(raw) ? raw : "none");
  // The side a transition keeps (PD-896): none for an effect without a side, left/right for flip and gallery, the axis
  // left/top for split, bars, doors and window (right/bottom are the same axis), and the four sides otherwise.
  function transitionDirFor(effect, raw) {
    const kind = transitionKind(effect);
    if (typeof raw !== "string" || !DIRECTIONS.has(raw) || TRANSITION_NO_DIRECTION.has(kind)) return undefined;
    if (TRANSITION_LR_ONLY.has(kind)) return raw === "right" ? "right" : raw === "left" ? "left" : undefined;
    if (TRANSITION_AXIS.has(kind)) return raw === "top" || raw === "bottom" ? "top" : "left";
    return raw;
  }
  const normalizeTransitionMs = (raw) => (Number.isInteger(raw) && raw >= 0 && raw <= MAX_TRANSITION_MS ? raw : undefined);
  function normalizeAdvanceAfterMs(raw) {
    if (typeof raw !== "number") return undefined;
    return Number.isFinite(raw) && raw >= 0 ? Math.min(MAX_ADVANCE_MS, Math.round(raw)) : undefined;
  }
  const DEFAULT_ANIM_MS = 500;
  const MAX_FOOTER_BYTES = 1024; // the file engine's limit, counted in UTF-8 bytes
  const MAX_GROUPS = 64;
  const MAX_NESTING = 8;
  const encoder = new TextEncoder();
  // The longest start of `text` within `limit` UTF-8 bytes, cut between characters.
  function clipBytes(text, limit) {
    let out = "", used = 0;
    for (const ch of String(text)) {
      used += encoder.encode(ch).length;
      if (used > limit) break;
      out += ch;
    }
    return out;
  }
  const FOOTER_SLOTS = Object.freeze({
    date: { left: 6.875, width: 22.5, align: "left" },
    text: { left: 33.125, width: 33.75, align: "center" },
    number: { left: 70.625, width: 22.5, align: "right" },
  });
  const FOOTER_TOP_PCT = 92.69;
  const FOOTER_HEIGHT_PCT = 5.32;
  const FOOTER_PT = 12;
  const round2 = (v) => Math.round(v * 100) / 100;
  const hex6 = (raw, fallback) => (typeof raw === "string" ? host.__CONSORSOFFICE_SLIDE_FX__.hex6(raw, fallback) : fallback);
  const finiteNumber = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  const stripControls = (raw) => String(raw).replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  const plainObject = (raw) => Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
  const asMs = (v, fallback) => {
    const n = finiteNumber(v);
    return n !== null ? Math.max(0, Math.min(MAX_ANIM_MS, Math.round(n))) : fallback;
  };
  const SIDE_DIRECTIONS = new Set(["left", "right", "top", "bottom"]);
  const SIDE_EFFECTS = new Set(["fly", "wipe", "blinds", "checkerboard", "randomBar"]);

  const MAX_PICTURE_BYTES = 32 * 1024 * 1024;

  function registerPictureData(b64) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    if (typeof b64 !== "string" || !b64 || !utils?.registerDocImage) return null;
    let bytes = null;
    try { bytes = utils.base64ToBytes(b64); } catch { bytes = null; }
    if (!bytes || bytes.length === 0 || bytes.length > MAX_PICTURE_BYTES) return null;
    const parse = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.parseImageHeader
      || host.__CONSORSOFFICE_SHEET_LAYOUT__?.parseImageHeader
      || host.__CONSORSOFFICE_DOC_IMAGE_API__?.parseImageHeader;
    const header = typeof parse === "function" ? parse(bytes) : null;
    if (!header || utils.imageAreaProblem?.(header)) return null;
    return { imageId: utils.registerDocImage(b64, header.format), mime: header.format === "jpg" ? "image/jpeg" : "image/png" };
  }

  function registerPicture(raw) {
    if (raw.imageId) return { kind: "picture", imageId: String(raw.imageId), mime: raw.mime === "image/jpeg" ? "image/jpeg" : "image/png" };
    const b64 = typeof raw.dataBase64 === "string" && raw.dataBase64 ? raw.dataBase64 : (typeof raw.data === "string" ? raw.data : "");
    const pic = registerPictureData(b64);
    return pic ? { kind: "picture", ...pic } : null;
  }

  function normalizeBackground(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (raw.kind === "solid") return { kind: "solid", color: hex6(raw.color, "FFFFFF") };
    if (raw.kind === "gradient") {
      const angleN = finiteNumber(raw.angleDeg) ?? 0;
      const angle = ((Math.round(angleN) % 360) + 360) % 360;
      return { kind: "gradient", from: hex6(raw.from, "FFFFFF"), to: hex6(raw.to, "CCCCCC"), angleDeg: angle };
    }
    return raw.kind === "picture" ? registerPicture(raw) : null;
  }

  function normalizeFooter(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out = {};
    if (raw.number === true) out.number = true;
    if (raw.date?.kind === "auto") out.date = { kind: "auto" };
    else if (raw.date?.kind === "fixed" && typeof raw.date.text === "string" && raw.date.text !== "") out.date = { kind: "fixed", text: clipBytes(raw.date.text, MAX_FOOTER_BYTES) };
    if (typeof raw.text === "string" && raw.text !== "") out.text = clipBytes(raw.text, MAX_FOOTER_BYTES);
    return Object.keys(out).length > 0 ? out : null;
  }

  function normalizeAnims(raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, MAX_ANIMS).flatMap((a) => {
      const effects = a && typeof a === "object" && Object.hasOwn(CLASS_EFFECTS, a.class) ? CLASS_EFFECTS[a.class] : null;
      if (typeof a?.target !== "string" || !effects?.includes(a.effect)) return [];
      // A motion path effect has a path in the canonical text and no other effect has one (PD-408).
      const path = a.effect === "motionPath" ? canonicalPath(a.path) : null;
      if ((a.effect === "motionPath") !== (path !== null)) return [];
      const shapeFallback = a.class === "exit" ? "out" : "in";
      const direction = a.effect === "shape"
        ? (SHAPE_DIRECTIONS.has(a.direction) ? a.direction : shapeFallback)
        : SIDE_EFFECTS.has(a.effect) && SIDE_DIRECTIONS.has(a.direction) ? a.direction : "bottom";
      const out = {
        target: a.target, class: a.class, effect: a.effect, start: STARTS.has(a.start) ? a.start : "onClick",
        durationMs: asMs(a.durationMs, DEFAULT_ANIM_MS), delayMs: asMs(a.delayMs, 0),
        direction,
        option: optionOf(a.class, a.effect, a.option),
      };
      if (path) out.path = path;
      if (COLOR_EFFECTS.has(a.effect) && typeof a.color === "string" && a.color.trim() !== "") {
        const c = hex6(a.color, "");
        if (c) out.color = c;
      }
      if (typeof a.trigger === "string" && a.trigger !== "") out.trigger = a.trigger;
      const snd = host.__CONSORSOFFICE_SLIDE_PARITY__?.normalizeSound?.(a.sound);
      if (snd) out.sound = snd;
      return [out];
    });
  }

  // `{ name, mediaId }` of a transition sound: a name of at most 64 characters without markup, and an audio clip the registry has.
  function normalizeTransitionSound(raw) {
    const clip = host.__CONSORSOFFICE_SLIDE_MEDIA__?.clipOf(raw?.mediaId);
    const name = [...String(raw?.name ?? "").replace(/[\u0000-\u001f\u007f-\u009f<>"&/\\]/g, "").trim()].slice(0, 64).join("");
    return clip?.kind === "audio" && name ? { name, mediaId: clip.id } : null;
  }

  function normalizeGroups(raw) {
    const cleanName = host.__CONSORSOFFICE_SLIDE_FX__?.cleanObjectName;
    const seen = new Set();
    return (Array.isArray(raw) ? raw : []).slice(0, 64).flatMap((g) => {
      const members = Array.isArray(g?.members) ? g.members.filter((m) => typeof m === "string" && m !== "") : [];
      if (typeof g?.id !== "string" || g.id === "" || seen.has(g.id) || members.length < 2) return [];
      seen.add(g.id);
      const out = { id: g.id, members };
      const name = typeof g.name === "string" ? (cleanName ? cleanName(g.name) : g.name.trim().slice(0, 64)) : "";
      if (name && name !== g.id) out.name = name;
      if (g.hidden === true) out.hidden = true;
      return [out];
    });
  }

  // `id` opened into its members in every group that holds it.
  function dissolve(live, id) {
    const gone = live.find((g) => g.id === id);
    if (!gone) return live;
    return live.filter((g) => g !== gone).map((g) => ({ ...g, members: g.members.flatMap((m) => (m === id ? gone.members : [m])) }));
  }

  // Groups past the count or nesting limit (or in a cycle) are opened into their members, as the file
  // readers do, so a slide from a file or a payload never keeps a chain the walkers would not stop on.
  function flattenExcess(groups) {
    const unique = [];
    const seen = new Set();
    for (const g of groups) {
      if (!g || typeof g.id !== "string" || g.id === "" || seen.has(g.id)) continue;
      seen.add(g.id);
      unique.push(g);
    }
    let live = unique;
    while (live.length > MAX_GROUPS) live = dissolve(live, live.at(-1).id);
    for (let pass = 0; pass <= unique.length; pass += 1) {
      const parent = new Map(live.flatMap((g) => g.members.map((m) => [m, g.id])));
      let offender = null;
      for (const g of live) {
        let cur = g.id, depth = 0;
        while (parent.has(cur) && depth <= MAX_NESTING + live.length && !(depth > 0 && cur === g.id)) { cur = parent.get(cur); depth += 1; }
        if ((depth > 0 && cur === g.id) || depth > MAX_NESTING) { offender = cur; break; }
      }
      if (!offender) return live;
      live = dissolve(live, offender);
    }
    return live;
  }

  // Groups and animations that point at elements or groups the slide no longer has: a group that falls
  // below two members dissolves, and what pointed at it points at its remaining member. A member can
  // belong to one group only, and a group id does not shadow an element id.
  function pruneRefs(groups, anims, elementIds) {
    const ids = elementIds instanceof Set ? elementIds : new Set(elementIds || []);
    const liveAnims = (Array.isArray(anims) ? anims : []).map((a) => ({ ...a }));
    let live = flattenExcess(
      (Array.isArray(groups) ? groups : [])
        .filter((g) => g && typeof g.id === "string" && !ids.has(g.id))
        .map((g) => ({ ...g, members: Array.isArray(g.members) ? [...g.members] : [] })),
    );
    for (let changed = true; changed;) {
      changed = false;
      const known = new Set([...ids, ...live.map((g) => g.id)]);
      const claimed = new Set();
      for (const g of live) {
        const members = [];
        for (const m of g.members) {
          if (known.has(m) && m !== g.id && !claimed.has(m)) {
            claimed.add(m);
            if (!members.includes(m)) members.push(m);
          }
        }
        if (members.length !== g.members.length) { g.members = members; changed = true; }
      }
      const dead = live.find((g) => g.members.length < 2);
      if (dead) {
        const heir = dead.members[0] || "";
        live = live.filter((g) => g !== dead);
        for (const g of live) g.members = g.members.map((m) => (m === dead.id ? heir : m)).filter(Boolean);
        for (const a of liveAnims) if (a.target === dead.id) a.target = heir;
        changed = true;
      }
    }
    const known = new Set([...ids, ...live.map((g) => g.id)]);
    // An effect whose trigger shape is gone goes with it.
    return { groups: live, anims: liveAnims.filter((a) => known.has(a.target) && (!a.trigger || known.has(a.trigger))) };
  }

  function normalize(raw, elementIds) {
    const { groups, anims } = pruneRefs(normalizeGroups(raw?.groups), normalizeAnims(raw?.anims), elementIds);
    const out = {};
    if (raw?.hidden === true) out.hidden = true;
    const background = normalizeBackground(raw?.background);
    if (background) out.background = background;
    const footer = normalizeFooter(raw?.footer);
    if (footer) out.footer = footer;
    if (groups.length > 0) out.groups = groups;
    if (anims.length > 0) out.anims = anims;
    // Transition side and show timing (PD-398): the side the effect moves toward, the wait before the show moves on by itself,
    // and a click that does not move it on. A side is kept only when the slide's transition takes it (PD-896).
    if (raw && typeof raw === "object" && Object.hasOwn(raw, "transition")) {
      const dir = transitionDirFor(raw.transition, raw.transitionDir);
      if (dir) out.transitionDir = dir;
    } else if (DIRECTIONS.has(raw?.transitionDir)) out.transitionDir = raw.transitionDir;
    const wait = normalizeAdvanceAfterMs(raw?.advanceAfterMs);
    if (wait !== undefined) out.advanceAfterMs = wait;    if (raw?.noClickAdvance === true) out.noClickAdvance = true;
    // How long the transition runs (`p14:dur`) and the sound that starts with it (`p:sndAc`), PD-443. The sound is a clip of the
    // media registry (`slide-media.js`), named by `mediaId`; the wire form (`mediaRef`) is made and read there.
    const ms = normalizeTransitionMs(raw?.transitionMs);
    if (ms !== undefined) out.transitionMs = ms;
    const sound = normalizeTransitionSound(raw?.transitionSound);
    if (sound) out.transitionSound = sound;
    else if (typeof raw?.transitionSoundPreset === "string" && TRANSITION_SOUND_PRESETS.has(raw.transitionSoundPreset)) {
      out.transitionSoundPreset = raw.transitionSoundPreset;
    }
    if (raw?.transitionSoundLoop === true) out.transitionSoundLoop = true;
    if (raw?.transitionSoundStop === true) out.transitionSoundStop = true;
    const lvls = host.__CONSORSOFFICE_SLIDE_PARITY__?.normalizeBulletLevels?.(raw?.bulletLevels);
    if (lvls) out.bulletLevels = lvls;
    // The 메모 of the slide (PD-449), `slide-comments.js`.
    const comments = host.__CONSORSOFFICE_SLIDE_COMMENTS__?.normalize(raw?.comments) ?? [];
    if (comments.length > 0) out.comments = comments;
    return out;
  }

  const idsOf = (elements) => new Set((elements || []).map((e) => e.id));

  // Slide-level fields for the state of a slide read from a file.
  const hydrate = (raw, elements) => ({ hidden: false, background: null, footer: null, groups: [], anims: [], ...normalize(raw, idsOf(elements)) });

  // Slide-level fields of a slide for the save payload.
  // `refOf(imageId, mime, base64)` names the picture in the deck's shared picture table; without it the
  // picture is inline (`data`), as a clipboard or Copilot payload carries it.
  function wire(slide, wireElements, refOf) {
    const out = normalize(slide, idsOf(wireElements));
    if (out.background?.kind === "picture") {
      const { imageId, mime } = out.background;
      const data = host.__CONSORSOFFICE_SHEET_UTILS__?.getDocImage?.(imageId)?.base64;
      if (!data) delete out.background;
      else out.background = refOf ? { kind: "picture", imageRef: refOf(imageId, mime, data) } : { kind: "picture", mime, data };
    }
    return out;
  }

  // The `images` table of an open result registered once per picture: `{ imageId, mime, naturalWidthPx,
  // naturalHeightPx }` by table id. Slides and elements then share that one buffer and its blob: URL. A picture the
  // engine would not take (empty, over `maxBytes` or the pixel limit) is left out and what points at it is dropped.
  function registerPictures(entries, parseHeader, maxBytes) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const byId = new Map();
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!utils || typeof e?.id !== "string" || typeof e.dataBase64 !== "string") continue;
      let bytes = null;
      try { bytes = utils.base64ToBytes(e.dataBase64); } catch { bytes = null; }
      if (!bytes || bytes.length === 0 || bytes.length > maxBytes) continue;
      const header = parseHeader(bytes);
      if (!header || utils.imageAreaProblem(header)) continue;
      byId.set(e.id, {
        imageId: utils.registerDocImage(e.dataBase64, header.format), mime: header.format === "jpg" ? "image/jpeg" : "image/png",
        naturalWidthPx: header.widthPx, naturalHeightPx: header.heightPx,
      });
    }
    return byId;
  }

  // `raw` (element or background) with its `imageRef` swapped for the registered picture; null when the table lacks it.
  function resolvePictureRef(raw, table) {
    if (typeof raw?.imageRef !== "string") return raw;
    const pic = table.get(raw.imageRef);
    return pic ? { ...raw, ...pic } : null;
  }

  // `slide` with a picture background that names the table resolved (or dropped when the table lacks it).
  function resolveBackgroundRef(slide, table) {
    const bg = slide?.background;
    if (bg?.kind !== "picture" || typeof bg.imageRef !== "string") return slide;
    return { ...slide, background: resolvePictureRef(bg, table) };
  }

  // The pictures of one deck payload, each once: `ref` gives the id a slide or element points at (the same
  // registered picture is the same id, so its base64 string is shared, not copied) and `list` is the table.
  function pictureTable() {
    const byImage = new Map();
    return {
      ref(imageId, mime, dataBase64) {
        let entry = byImage.get(imageId);
        if (!entry) {
          entry = { id: "img-" + (byImage.size + 1), mime, dataBase64 };
          byImage.set(imageId, entry);
        }
        return entry.id;
      },
      list: () => [...byImage.values()],
    };
  }

  // Drops references to elements the slide no longer has; called after elements are removed.
  function prune(slide) {
    const { groups, anims } = pruneRefs(slide.groups || [], slide.anims || [], idsOf(slide.elements));
    slide.groups = groups;
    slide.anims = anims;
  }

  function backgroundCss(bg) {
    if (!bg) return "";
    if (bg.kind === "solid") return "#" + bg.color;
    if (bg.kind === "gradient") return `linear-gradient(${(bg.angleDeg + 90) % 360}deg, #${bg.from}, #${bg.to})`;
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const url = utils?.docImageUrl?.(bg.imageId) || (utils?.getDocImage?.(bg.imageId)?.base64 ? `data:${bg.mime};base64,${utils.getDocImage(bg.imageId).base64}` : "");
    return url ? `url("${url}") center / 100% 100% no-repeat` : "";
  }

  function todayText(now = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  }

  // The footer fields of a slide as text, in date, text, number order.
  function footerParts(slide, index) {
    const f = slide?.footer;
    if (!f) return [];
    const parts = [];
    if (f.date) parts.push(["date", f.date.kind === "auto" ? todayText() : f.date.text]);
    if (f.text) parts.push(["text", f.text]);
    if (f.number) {
      const start = Number.isInteger(slide?.numberStart) && slide.numberStart >= 1 && slide.numberStart <= 9999 ? slide.numberStart : 1;
      parts.push(["number", String(index + start)]);
    }
    return parts;
  }

  function footerLayer(document, slide, index, stage) {
    const layer = document.createElement("div");
    layer.className = "slide-footer-layer";
    layer.setAttribute("aria-hidden", "true");
    for (const [slot, text] of footerParts(slide, index)) {
      const spec = FOOTER_SLOTS[slot];
      const item = document.createElement("div");
      item.className = "slide-footer-item";
      item.dataset.slot = slot;
      item.textContent = text;
      item.style.left = spec.left + "%";
      item.style.width = spec.width + "%";
      item.style.top = FOOTER_TOP_PCT + "%";
      item.style.height = FOOTER_HEIGHT_PCT + "%";
      item.style.justifyContent = spec.align === "left" ? "flex-start" : spec.align === "right" ? "flex-end" : "center";
      item.style.fontSize = round2((FOOTER_PT / stage.w) * 100) + "cqw";
      layer.appendChild(item);
    }
    return layer;
  }

  // Background, master layer, and footer fields of a slide on a stage box or a show frame.
  function paintStage(document, node, slide, index, stage) {
    node.style.background = backgroundCss(slide?.background);
    host.__CONSORSOFFICE_SLIDE_PARITY__?.paintMasterLayer?.(document, node, slide, stage);
    node.querySelector(":scope > .slide-footer-layer")?.remove();
    if (slide?.footer) node.appendChild(footerLayer(document, slide, index, stage));
  }

  // Deck-wide settings (PD-398): the show's repeat flag, manual advance and the theme color scheme. The deck has no object of its
  // own, so every slide carries them (as it does the aspect ratio) and the first slide's are the deck's.
  const SCHEME_SLOTS = 12;
  function normalizeScheme(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.colors)) return null;
    const colors = raw.colors.map((c) => hex6(c, ""));
    if (colors.length !== SCHEME_SLOTS || colors.includes("")) return null;
    const name = typeof raw.name === "string" ? raw.name.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 64) : "";
    return { name, colors };
  }

  function normalizeHandoutFooter(raw) {
    if (!plainObject(raw)) return null;
    let date = null;
    if (plainObject(raw.date)) {
      const kind = raw.date.kind;
      if (kind === "fixed") {
        const fixed = typeof raw.date.text === "string" ? stripControls(raw.date.text).trim().slice(0, 128) : "";
        date = fixed ? { kind: "fixed", text: fixed } : { kind: "auto" };
      } else if (kind === "auto") {
        date = { kind: "auto" };
      }
    }
    const header = typeof raw.header === "string" ? stripControls(raw.header).trim().slice(0, 256) : "";
    const footer = typeof raw.footer === "string" ? stripControls(raw.footer).trim().slice(0, 256) : "";
    const pageNumber = raw.pageNumber === true;
    if (!date && !header && !footer && !pageNumber) return null;
    const out = {};
    if (date) out.date = date;
    if (header) out.header = header;
    if (footer) out.footer = footer;
    if (pageNumber) out.pageNumber = true;
    return out;
  }

  function normalizeHandoutMaster(raw) {
    if (!plainObject(raw)) return null;
    const spp = finiteNumber(raw.slidesPerPage);
    const out = {
      slidesPerPage: spp !== null && Number.isInteger(spp) && HANDOUT_COUNTS.has(spp) ? spp : 6,
      landscape: raw.landscape === true,
      showHeader: raw.showHeader !== false,
      showDate: raw.showDate !== false,
      showFooter: raw.showFooter !== false,
      showPageNumber: raw.showPageNumber !== false,
    };
    const bg = hex6(raw.backgroundHex, "");
    if (bg) out.backgroundHex = bg;
    if (out.slidesPerPage === 6 && !out.landscape && !out.backgroundHex && out.showHeader && out.showDate && out.showFooter && out.showPageNumber) return null;
    return out;
  }

  function normalizeNotesMaster(raw) {
    if (!plainObject(raw)) return null;
    const out = {
      landscape: raw.landscape === true,
      showHeader: raw.showHeader !== false,
      showDate: raw.showDate !== false,
      showFooter: raw.showFooter !== false,
      showPageNumber: raw.showPageNumber !== false,
    };
    const bg = hex6(raw.backgroundHex, "");
    if (bg) out.backgroundHex = bg;
    const font = typeof raw.font === "string" ? raw.font.replace(/[\u0000-\u001f\u007f-\u009f<>"&]/g, "").trim().slice(0, 64) : "";
    if (font) out.font = font;
    const pt = finiteNumber(raw.fontSizePt);
    if (pt !== null && pt >= 6 && pt <= 144) out.fontSizePt = Math.round(pt * 100) / 100;
    const clr = hex6(raw.colorHex, "");
    if (clr) out.colorHex = clr;
    if (!out.landscape && !out.backgroundHex && !out.font && !out.fontSizePt && !out.colorHex && out.showHeader && out.showDate && out.showFooter && out.showPageNumber) return null;
    return out;
  }

  const MASTER_PLACEHOLDERS = Object.freeze({ title: true, text: true, date: false, slideNumber: false, footer: false });
  function normalizeMasterPlaceholders(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const [key, fallback] of Object.entries(MASTER_PLACEHOLDERS)) {
      out[key] = typeof src[key] === "boolean" ? src[key] : fallback;
    }
    return out;
  }
  const isDefaultMasterPlaceholders = (ph) => Object.entries(MASTER_PLACEHOLDERS).every(([key, value]) => ph[key] === value);

  const MASTER_ELEMENT_KINDS = new Set(["textbox", "textBox", "shape", "image"]);
  function sanitizeMasterElements(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of raw) {
      if (out.length >= 32) break;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      if (!MASTER_ELEMENT_KINDS.has(entry.kind) || typeof entry.id !== "string") continue;
      const id = entry.id.trim().slice(0, 64);
      if (!id || seen.has(id)) continue;
      let copy;
      try {
        copy = structuredClone(entry);
      } catch {
        continue;
      }
      seen.add(id);
      out.push(copy);
    }
    return out;
  }

  // The deck fields of a slide read from a file (`res` is the whole open result).
  function deckFields(res) {
    const out = {};
    if (res?.showLoop === true) out.showLoop = true;
    if (res?.manualAdvance === true) out.manualAdvance = true;
    const numberStart = res?.numberStart;
    if (Number.isInteger(numberStart) && numberStart >= 1 && numberStart <= 9999 && numberStart !== 1) out.numberStart = numberStart;
    const scheme = normalizeScheme(res?.colorScheme);
    if (scheme) out.colorScheme = scheme;
    // The drawing guides (PD-402): at most 64 lines inside the page cap, shown or not.
    const guides = host.__CONSORSOFFICE_SLIDE_GUIDES_MATH__?.normalizeGuides(res?.guides) ?? [];
    if (guides.length > 0) out.guides = guides;
    if (res?.showGuides === true) out.showGuides = true;
    // The view part of the opened file travels back untouched, so a save keeps the file's other views (64 KiB at most).
    if (typeof res?.viewProps === "string" && res.viewProps.length <= 65536) out.viewProps = res.viewProps;
    const props = host.__CONSORSOFFICE_OFFICE_PROPS__?.normalize(res?.properties);
    if (props) out.properties = props;
    const parity = host.__CONSORSOFFICE_SLIDE_PARITY__;
    const fs = parity?.normalizeFontScheme?.(res?.fontScheme);
    if (fs) out.fontScheme = fs;
    const md = parity?.normalizeMasterDefaults?.(res?.masterDefaults);
    if (md) out.masterDefaults = md;
    const masterElements = sanitizeMasterElements(res?.masterElements);
    if (masterElements.length > 0) out.masterElements = masterElements;
    if (res?.masterPlaceholders && typeof res.masterPlaceholders === "object" && !Array.isArray(res.masterPlaceholders)) {
      const placeholders = normalizeMasterPlaceholders(res.masterPlaceholders);
      if (!isDefaultMasterPlaceholders(placeholders)) out.masterPlaceholders = placeholders;
    }
    const hf = normalizeHandoutFooter(res?.handoutFooter);
    if (hf) out.handoutFooter = hf;
    const hm = normalizeHandoutMaster(res?.handoutMaster);
    if (hm) out.handoutMaster = hm;
    const nm = normalizeNotesMaster(res?.notesMaster);
    if (nm) out.notesMaster = nm;
    return out;
  }

  // The deck fields of the save payload, taken from the first slide.
  const deckWire = (first) => deckFields(first);

  host.__CONSORSOFFICE_SLIDE_EXT__ = {
    deckFields, deckWire, normalizeScheme, normalizeHandoutFooter, normalizeHandoutMaster, normalizeNotesMaster,
    MASTER_PLACEHOLDERS, normalizeMasterPlaceholders,
    CLASS_EFFECTS, COLOR_EFFECTS, EFFECT_OPTIONS, MAX_ANIMS, defaultOption, optionOf, canonicalPath, clipBytes, normalize, hydrate, wire, pictureTable, registerPictureData, registerPictures, resolvePictureRef, resolveBackgroundRef, prune, pruneRefs, paintStage, footerParts, backgroundCss, todayText,
    MAX_ADVANCE_MS, MAX_TRANSITION_MS, TRANSITION_SIDE, TRANSITION_AXIS, TRANSITION_LR_ONLY, TRANSITION_NO_DIRECTION, TRANSITION_SOUND_PRESETS,
    transitionKind, transitionDirFor, normalizeTransitionMs, normalizeAdvanceAfterMs,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
