(function (host) {
  "use strict";

  // Text effects of a run beyond bold, italic, single underline and single strikethrough (PD-376), the 글꼴 tab's 이중 취소선,
  // 작은 대문자, 모두 대문자, 숨김, 밑줄 스타일 and 강조점. A run carries them as one integer (`textfx`), packed like the engine's
  // `TextFx::pack`: bit 0 double strikethrough, bit 1 small capitals, bit 2 all capitals, bit 3 hidden, bits 4-6 the emphasis
  // mark (0 none, 1 dot, 2 comma, 3 circle, 4 dot below) and bits 7-11 the underline style (0 single ... 16, the index of the
  // `ST_Underline` names that have a line). The underline colour is a separate run value (`ucolor`).

  const MAX_PACKED = 2 ** 12 - 1;
  const MAX_EMPHASIS = 4;
  const MAX_UNDERLINE_STYLE = 16;
  const DOUBLE_STRIKE = 1;
  const SMALL_CAPS = 2;
  const ALL_CAPS = 4;
  const HIDDEN = 8;
  const EMPHASIS_SHIFT = 4;
  const UNDERLINE_SHIFT = 7;
  const HIDDEN_OPACITY = "0.55";
  const HEAVY_THICKNESS = "2px";
  const MAX_GRADIENT_STOPS = 10;
  const LEGACY_TGRAD_RE = /^([0-9a-f]{6}),([0-9a-f]{6}),(0|[1-9]\d{0,2})$/i;
  const GRAD_KINDS = new Set(["linear", "radial", "rectangular", "path"]);
  const GRAD_DIRS = new Set(["center", "tl", "tr", "bl", "br"]);
  const GRAD_DIR_CSS = {
    center: "50% 50%",
    tl: "0% 0%",
    tr: "100% 0%",
    bl: "0% 100%",
    br: "100% 100%",
  };

  function parseGradient(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!text || text.length > 256) return null;
    if (!text.includes(";")) {
      const m = LEGACY_TGRAD_RE.exec(text);
      if (!m) return null;
      const angle = Number(m[3]);
      if (!Number.isInteger(angle) || angle < 0 || angle > 359) return null;
      return {
        kind: "linear",
        direction: "center",
        angleDeg: angle,
        stops: [
          { pos: 0, color: m[1].toUpperCase(), alpha: 100 },
          { pos: 100, color: m[2].toUpperCase(), alpha: 100 },
        ],
      };
    }
    const segs = text.split(";");
    if (segs.length !== 3) return null;
    const kind = segs[0].trim();
    const param = segs[1].trim();
    const stopList = segs[2].trim();
    if (!GRAD_KINDS.has(kind) || !stopList) return null;
    let direction = "center";
    let angleDeg = 0;
    if (kind === "linear") {
      if (!/^(0|[1-9]\d{0,2})$/.test(param)) return null;
      angleDeg = Number(param);
      if (!Number.isInteger(angleDeg) || angleDeg < 0 || angleDeg > 359) return null;
    } else if (kind === "path") {
      if (param !== "center") return null;
    } else {
      if (!GRAD_DIRS.has(param)) return null;
      direction = param;
    }
    const parts = stopList.split(",");
    if (parts.length < 2 || parts.length > MAX_GRADIENT_STOPS) return null;
    const stops = [];
    for (const part of parts) {
      const f = part.split(":");
      if (f.length !== 2 && f.length !== 3) return null;
      const posStr = f[0].trim();
      const colorStr = f[1].trim();
      if (!/^(0|[1-9]\d{0,2})$/.test(posStr) || !/^[0-9a-f]{6}$/i.test(colorStr)) return null;
      const pos = Number(posStr);
      if (pos < 0 || pos > 100) return null;
      let alpha = 100;
      if (f.length === 3) {
        const aStr = f[2].trim();
        if (!/^(0|[1-9]\d{0,2})$/.test(aStr)) return null;
        alpha = Number(aStr);
        if (alpha < 0 || alpha > 100) return null;
      }
      stops.push({ pos, color: colorStr.toUpperCase(), alpha });
    }
    stops.sort((a, b) => a.pos - b.pos);
    return { kind, direction, angleDeg, stops };
  }

  function formatGradient(spec) {
    if (!spec || !GRAD_KINDS.has(spec.kind) || !Array.isArray(spec.stops)) return null;
    if (spec.stops.length < 2 || spec.stops.length > MAX_GRADIENT_STOPS) return null;
    const stops = spec.stops.map((s) => ({
      pos: Math.max(0, Math.min(100, Math.round(Number(s.pos) || 0))),
      color: String(s.color || "").replace(/^#/, "").toUpperCase(),
      alpha: s.alpha == null ? 100 : Math.max(0, Math.min(100, Math.round(Number(s.alpha)))),
    }));
    if (stops.some((s) => !/^[0-9A-F]{6}$/.test(s.color))) return null;
    stops.sort((a, b) => a.pos - b.pos);
    const angle = Math.max(0, Math.min(359, Math.round(Number(spec.angleDeg) || 0)));
    const dir = spec.kind === "path" ? "center" : (GRAD_DIRS.has(spec.direction) ? spec.direction : "center");
    if (
      spec.kind === "linear"
      && stops.length === 2
      && stops[0].pos === 0
      && stops[1].pos === 100
      && stops[0].alpha === 100
      && stops[1].alpha === 100
    ) {
      return `${stops[0].color},${stops[1].color},${angle}`;
    }
    const param = spec.kind === "linear" ? String(angle) : dir;
    const encoded = stops
      .map((s) => (s.alpha < 100 ? `${s.pos}:${s.color}:${s.alpha}` : `${s.pos}:${s.color}`))
      .join(",");
    return `${spec.kind};${param};${encoded}`;
  }

  function normalizeGradient(raw) {
    const parsed = parseGradient(raw);
    return parsed ? formatGradient(parsed) : undefined;
  }

  function stopColorCss(stop) {
    if (stop.alpha >= 100) return `#${stop.color}`;
    const r = parseInt(stop.color.slice(0, 2), 16);
    const g = parseInt(stop.color.slice(2, 4), 16);
    const b = parseInt(stop.color.slice(4, 6), 16);
    const a = Math.round(stop.alpha) / 100;
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  function gradientCss(rawOrSpec) {
    const spec = typeof rawOrSpec === "string" ? parseGradient(rawOrSpec) : rawOrSpec;
    if (!spec || !Array.isArray(spec.stops) || spec.stops.length < 2) return "";
    const stops = [...spec.stops].sort((a, b) => (Number(a.pos) || 0) - (Number(b.pos) || 0));
    const plainTwo = spec.kind === "linear"
      && stops.length === 2
      && stops[0].pos === 0
      && stops[1].pos === 100
      && stops[0].alpha === 100
      && stops[1].alpha === 100;
    if (plainTwo) {
      return `linear-gradient(${spec.angleDeg}deg, #${stops[0].color}, #${stops[1].color})`;
    }
    const stopList = stops.map((s) => `${stopColorCss(s)} ${s.pos}%`).join(", ");
    if (spec.kind === "linear") return `linear-gradient(${spec.angleDeg}deg, ${stopList})`;
    const at = GRAD_DIR_CSS[spec.direction] || "50% 50%";
    if (spec.kind === "radial") return `radial-gradient(circle at ${at}, ${stopList})`;
    return `radial-gradient(closest-side at ${at}, ${stopList})`;
  }

  // CSS `text-decoration-style` and whether the line is heavy, per underline style index.
  const UNDERLINE_CSS = [
    ["solid", false], ["solid", false], ["double", false], ["solid", true], ["dotted", false], ["dotted", true], ["dashed", false],
    ["dashed", true], ["dashed", false], ["dashed", true], ["dashed", false], ["dashed", true], ["dashed", false], ["dashed", true],
    ["wavy", false], ["wavy", true], ["wavy", false],
  ];
  // CSS `text-emphasis-style` and position per emphasis mark (CSS has no comma: its nearest is the sesame).
  const EMPHASIS_CSS = [null, ["filled dot", "over right"], ["filled sesame", "over right"], ["open circle", "over right"], ["filled dot", "under right"]];

  const parts = (packed) => ({
    doubleStrike: (packed & DOUBLE_STRIKE) !== 0,
    smallCaps: (packed & SMALL_CAPS) !== 0,
    allCaps: (packed & ALL_CAPS) !== 0,
    hidden: (packed & HIDDEN) !== 0,
    emphasis: (packed >> EMPHASIS_SHIFT) & 7,
    underline: (packed >> UNDERLINE_SHIFT) & 31,
  });

  // Whether `packed` is a value the engine accepts: an integer in range with a known emphasis mark and underline style.
  function valid(packed) {
    if (!Number.isInteger(packed) || packed < 0 || packed > MAX_PACKED) return false;
    const p = parts(packed);
    return p.emphasis <= MAX_EMPHASIS && p.underline <= MAX_UNDERLINE_STYLE;
  }

  function pack({ doubleStrike = false, smallCaps = false, allCaps = false, hidden = false, emphasis = 0, underline = 0 }) {
    return (doubleStrike ? DOUBLE_STRIKE : 0) | (smallCaps ? SMALL_CAPS : 0) | (allCaps ? ALL_CAPS : 0) | (hidden ? HIDDEN : 0)
      | (emphasis << EMPHASIS_SHIFT) | (underline << UNDERLINE_SHIFT);
  }

  // The bits of the packed value the dialog's controls in `keys` (`dstrike`, `smallcaps`, `allcaps`, `hidden`, `emphasis`,
  // `ulstyle`) own, for a `{ mask, value }` patch.
  const KEY_MASK = { dstrike: DOUBLE_STRIKE, smallcaps: SMALL_CAPS, allcaps: ALL_CAPS, hidden: HIDDEN, emphasis: 7 << EMPHASIS_SHIFT, ulstyle: 31 << UNDERLINE_SHIFT };
  const maskOf = (keys) => [...keys].reduce((mask, key) => mask | (KEY_MASK[key] || 0), 0);

  // Screen drawing of a run format `fmt` (`underline`, `strike`, `textfx`, `ucolor`): every key is set, empty when it does not
  // apply. `textDecoration` stays empty for a run without effects, so the run's plain decoration is kept. Hidden text is drawn
  // dimmed (a word processor hides it unless it shows hidden text; the editor keeps it visible so it can be selected).
  function css(fmt) {
    const out = {
      textDecoration: "", textDecorationStyle: "", textDecorationColor: "", textDecorationThickness: "", fontVariantCaps: "",
      textTransform: "", opacity: "", textEmphasisStyle: "", textEmphasisPosition: "",
      webkitTextFillColor: "", webkitTextStroke: "", textShadow: "",
      backgroundImage: "", backgroundClip: "", webkitBackgroundClip: "",
    };
    const packed = valid(fmt.textfx || 0) ? fmt.textfx || 0 : 0;
    if (packed !== 0 || fmt.ucolor) {
      const p = parts(packed);
      const lines = [fmt.underline ? "underline" : "", fmt.strike || p.doubleStrike ? "line-through" : ""].filter(Boolean);
      out.textDecoration = lines.join(" ");
      if (fmt.underline) {
        const [style, heavy] = UNDERLINE_CSS[p.underline];
        out.textDecorationStyle = style;
        if (heavy) out.textDecorationThickness = HEAVY_THICKNESS;
      } else if (p.doubleStrike) {
        out.textDecorationStyle = "double";
      }
      if (fmt.ucolor && fmt.underline) out.textDecorationColor = `#${fmt.ucolor}`;
      if (p.smallCaps) out.fontVariantCaps = "small-caps";
      if (p.allCaps) out.textTransform = "uppercase";
      if (p.hidden) out.opacity = HIDDEN_OPACITY;
      const mark = EMPHASIS_CSS[p.emphasis];
      if (mark) [out.textEmphasisStyle, out.textEmphasisPosition] = mark;
    }
    if (fmt.tfill) out.webkitTextFillColor = `#${fmt.tfill}`;
    const gradImage = fmt.tgrad ? gradientCss(String(fmt.tgrad)) : "";
    if (gradImage) {
      out.backgroundImage = gradImage;
      out.backgroundClip = "text";
      out.webkitBackgroundClip = "text";
      out.webkitTextFillColor = "transparent";
    }
    if (fmt.toutline) {
      const pt = Math.max(0.25, Math.min(100, (Number(fmt.toutlinew) || 4) / 4));
      out.webkitTextStroke = `${pt}pt #${fmt.toutline}`;
    }
    const shadows = [];
    if (fmt.tshadow) shadows.push("1.5px 1.5px 2px rgba(0, 0, 0, 0.4)");
    if (fmt.tglow) shadows.push(`0 0 6px #${fmt.tglow}`);
    if (fmt.treflect) shadows.push("0 0.7em 2px rgba(0, 0, 0, 0.22)");
    if (shadows.length > 0) out.textShadow = shadows.join(", ");
    return out;
  }

  host.__CONSORSOFFICE_DOC_TEXT_FX__ = {
    MAX_PACKED, MAX_UNDERLINE_STYLE, MAX_GRADIENT_STOPS, valid, pack, parts, css, maskOf,
    parseGradient, formatGradient, normalizeGradient, gradientCss,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
