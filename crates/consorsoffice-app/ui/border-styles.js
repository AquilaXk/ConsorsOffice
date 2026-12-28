(function (host) {
  "use strict";

  // Border and shading dialog icon sets (PD-591): line samples, widths, patterns and side marks are drawn as SVG from
  // the reference dialog measurements so every combo entry and preview uses the same shapes in both themes.

  const NS = "http://www.w3.org/2000/svg";
  const ROOT_ATTRIBUTES = new Set(["viewBox", "role", "aria-label", "xmlns"]);
  const svg = (w, h, body, label) => '<svg xmlns="' + NS + '" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="' + label + '">' + body + "</svg>";
  const line = (x1, x2, y, stroke, dash, cap) => '<line x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '" stroke="currentColor" stroke-width="' + stroke + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : "") + (cap ? ' stroke-linecap="' + cap + '"' : "") + "/>";
  const band = (y, h, extra) => '<rect x="10.5" y="' + y + '" width="104" height="' + h + '" fill="currentColor"' + (extra ? " " + extra : "") + "/>";

  function wavePath(y, amp, half) {
    let d = "M10.5 " + y;
    let x = 10.5;
    let up = false;
    while (x < 114) {
      const nx = Math.min(114.5, x + half * 2);
      d += " q" + half + " " + (up ? -amp : amp) + " " + (nx - x) + " 0";
      x = nx;
      up = !up;
    }
    return '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.1"/>';
  }

  function dashLine(y, stroke, dash, cap) {
    return line(10.5, 114.5, y, stroke, dash, cap);
  }

  function docPattern(kind) {
    switch (kind) {
      case "single": return dashLine(10, 1, "");
      case "dot": return dashLine(10, 1, "1 1");
      case "dashSmall": return dashLine(10, 1, "3 1");
      case "dashed": return dashLine(10, 1, "3 3");
      case "dashDot": return dashLine(10, 1, "4 2 2 2");
      case "dashDotDot": return dashLine(10, 1, "1 1 1 1 3 1");
      case "double": return band(9, 1) + band(11, 1);
      case "triple": return band(8, 1) + band(10, 1) + band(12, 1);
      case "thickThin": return band(7.5, 3) + band(11.5, 1);
      case "thinThick": return band(7.5, 1) + band(9.5, 3);
      case "thinThickThin": return band(7.5, 1) + band(9, 2) + band(12, 1);
      case "thickMedium": return band(7, 3) + band(11, 2);
      case "mediumThick": return band(7, 2) + band(10.5, 3);
      case "tripleThick": return band(5, 2) + band(8, 4) + band(13, 2);
      case "mediumThin": return band(7.5, 2) + band(11.5, 1);
      case "thinMedium": return band(7.5, 1) + band(10.5, 2);
      case "thinMediumThin": return band(6, 1) + band(9, 2) + band(13, 1);
      case "wave": return wavePath(7, -2.2, 3) + wavePath(13, 2.2, 3);
      case "thickWave": return wavePath(8, -2.2, 3) + wavePath(12, 2.2, 3);
      case "diagonal": {
        let d = "M";
        for (let x = 10; x < 112; x += 5) d += (x === 10 ? "" : " ") + "M" + x + " 12 l3 -5 M" + x + " 12 l1.5 0";
        return '<path d="' + d.slice(1) + '" fill="none" stroke="currentColor" stroke-width="2"/>';
      }
      case "heavy": return band(8, 4);
      case "heavyAlt": return band(8, 4);
      case "doubleThin": return band(8, 1) + band(11, 1);
      case "doubleThinAlt": return band(8, 1) + band(11.5, 1);
      case "dotDash": return dashLine(10, 2.6, "2 3", "round");
      default: return dashLine(10, 1, "");
    }
  }

  const DOC_STYLES = [
    ["single", "실선"],
    ["dot", "가는 점선"],
    ["dashSmall", "짧은 파선"],
    ["dashed", "파선"],
    ["dashDot", "일점 쇄선"],
    ["dashDotDot", "이점 쇄선"],
    ["double", "이중선"],
    ["triple", "삼중선"],
    ["thickThin", "굵은 얇은 선"],
    ["thinThick", "얇은 굵은 선"],
    ["thinThickThin", "얇은 굵은 얇은 선"],
    ["thickMedium", "굵은 보통 선"],
    ["mediumThick", "보통 굵은 선"],
    ["tripleThick", "굵은 삼중선"],
    ["mediumThin", "보통 얇은 선"],
    ["thinMedium", "얇은 보통 선"],
    ["thinMediumThin", "얇은 보통 얇은 선"],
    ["wave", "물결선"],
    ["thickWave", "굵은 물결선"],
    ["diagonal", "빗금선"],
    ["heavy", "굵은 실선"],
    ["heavyAlt", "굵은 테두리"],
    ["doubleThin", "가는 이중선"],
    ["doubleThinAlt", "가는 이중 테두리"],
    ["dotDash", "점 파선"],
  ];

  const SHEET_STYLES = [
    ["thin", "가는 실선"],
    ["hair", "가는 점선"],
    ["dotted", "점선"],
    ["dashed", "파선"],
    ["dashDot", "일점 쇄선"],
    ["dashDotDot", "이점 쇄선"],
    ["mediumDashDotDot", "보통 이점 쇄선"],
    ["mediumDashDot", "보통 일점 쇄선"],
    ["mediumDashed", "보통 파선"],
    ["medium", "보통 실선"],
    ["thick", "굵은 실선"],
    ["slantDashDot", "경사 일점 쇄선"],
    ["double", "이중 실선"],
  ];

  function sheetPattern(kind) {
    const l = (y, stroke, dash, cap, extra) => line(5, 77, y, stroke, dash, cap, extra);
    switch (kind) {
      case "thin": return l(9, 1, "");
      case "hair": return l(9, 1, "3 3");
      case "dotted": return l(9, 1, "4 3");
      case "dashed": return l(9, 1, "7 4");
      case "dashDot": return l(9, 1, "5 2 2 2");
      case "dashDotDot": return l(9, 1, "2 2 2 2 11 2");
      case "mediumDashDotDot": return l(9, 2, "3 2 3 2 12 2");
      case "mediumDashDot": return l(9, 2, "16 2 4 2");
      case "mediumDashed": return l(9, 2, "12 3");
      case "medium": return l(9, 2, "");
      case "thick": return l(9, 3, "");
      case "slantDashDot": return '<g transform="translate(2 9) skewX(-22)"><line x1="4" y1="0" x2="74" y2="0" stroke="currentColor" stroke-width="2" stroke-dasharray="7 2 3 2"/></g>';
      case "double": return l(8, 1, "") + l(10, 1, "");
      default: return l(9, 1, "");
    }
  }

  const HWP_STYLES = [
    ["none", "테두리 없음"],
    ["solid", "실선"],
    ["longDash", "긴 파선"],
    ["dot", "점선"],
    ["dashDot", "일점 쇄선"],
    ["dashDotDot", "이점 쇄선"],
    ["dash", "파선"],
    ["dotLongDash", "점-긴 파선"],
    ["double", "이중선"],
    ["thinThick", "얇은 굵은 선"],
    ["thickThin", "굵은 얇은 선"],
  ];

  function hwpPattern(kind) {
    const l = (y, stroke, dash, cap) => line(10.5, 114.5, y, stroke, dash, cap);
    switch (kind) {
      case "none": return "";
      case "solid": return l(10, 1, "");
      case "longDash": return l(10, 1, "3 1");
      case "dot": return l(10, 1, "1 1");
      case "dashDot": return l(10, 1, "4 2 2 2");
      case "dashDotDot": return l(10, 1, "1 1 1 1 3 1");
      case "dash": return l(10, 1, "3 3");
      case "dotLongDash": return l(10, 2.6, "2 3", "round");
      case "double": return band(9, 1) + band(11, 1);
      case "thinThick": return band(7.5, 1) + band(9.5, 3);
      case "thickThin": return band(7.5, 3) + band(11.5, 1);
      default: return "";
    }
  }

  const DOC_WIDTHS = ["2", "4", "6", "8", "12", "18", "24", "36", "48"];
  const HWP_WIDTH_VALUES = ["0.1", "0.12", "0.15", "0.2", "0.25", "0.3", "0.4", "0.5", "0.6", "0.7", "1", "1.5", "2", "3", "4", "5"];
  const HWP_WIDTH_LABELS = ["0.1 mm", "0.12 mm", "0.15 mm", "0.2 mm", "0.25 mm", "0.3 mm", "0.4 mm", "0.5 mm", "0.6 mm", "0.7 mm", "1 mm", "1.5 mm", "2 mm", "3 mm", "4 mm", "5 mm"];
  const HWP_WIDTH_HEIGHTS = [1, 1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

  function widthIcon(h, label) {
    const lineH = Math.max(1, h);
    const y = 9 - lineH / 2;
    return svg(88, 18, '<rect x="25" y="' + y + '" width="60" height="' + lineH + '" fill="currentColor"/>', label);
  }

  // Repeating decorative art (picture) borders matching ECMA-376 ST_Border art values (PD-1101).
  const PAGE_BORDER_ARTS = [
    ["none", "(없음)"],
    ["apples", "사과"],
    ["balloons3Colors", "풍선"],
    ["cakeSlice", "케이크"],
    ["hearts", "하트"],
    ["stars", "별"],
    ["starsBlack", "검은 별"],
    ["trees", "나무"],
    ["snowflakes", "눈송이"],
    ["moons", "달"],
    ["musicNotes", "음표"],
    ["diamondsGray", "마름모"],
    ["basicBlackDots", "검은 점"],
    ["basicBlackSquares", "검은 사각형"],
    ["basicBlackDashes", "검은 파선"],
    ["chainLink", "사슬"],
    ["triangles", "삼각형"],
  ];

  const sanitizeArtColor = (raw) => {
    if (raw === "currentColor") return "currentColor";
    const h = String(raw ?? "").replace(/^#/, "").toUpperCase();
    return /^[0-9A-F]{6}$/.test(h) ? "#" + h : "#000000";
  };

  // Pure vector SVG motif centered in a 24x24 box for each ECMA-376 ST_Border art value (PD-1101).
  function artMotifBody(kind, color) {
    const ink = sanitizeArtColor(color);
    const mono = ink === "currentColor";
    switch (kind) {
      case "apples":
        return '<circle cx="12" cy="13.5" r="6.5" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#c0392b" : ink) + '"/><path d="M12 7c0-2.5 2-3.5 3.5-3.5" fill="none" stroke="' + (mono ? "currentColor" : "#2e7d32") + '" stroke-width="1.8" stroke-linecap="round"/><ellipse cx="14.8" cy="6.2" rx="2.6" ry="1.4" transform="rotate(-25 14.8 6.2)" fill="' + (mono ? "currentColor" : "#4caf50") + '"/>';
      case "balloons3Colors":
        return '<ellipse cx="12" cy="9.5" rx="5.2" ry="6.2" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#2980b9" : ink) + '"/><path d="M12 15.7l-1.5 2h3z" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#2980b9" : ink) + '"/><path d="M12 17.7c0 2-1.5 2.8-1 4.3" fill="none" stroke="' + (mono ? "currentColor" : "#555555") + '" stroke-width="1.1"/>';
      case "cakeSlice":
        return '<path d="M5 17h14v-5L12 6l-7 6z" fill="' + (mono ? "none" : "#f5d6ba") + '" stroke="' + ink + '" stroke-width="1.2"/><path d="M5 12h14v2.2H5z" fill="' + (mono ? "currentColor" : "#e57373") + '"/><circle cx="12" cy="6.2" r="1.8" fill="' + (mono ? "currentColor" : "#c0392b") + '"/>';
      case "hearts":
        return '<path d="M12 19.2c-4.5-3-7.5-5.7-7.5-9.2 0-2.3 1.8-4 4-4 1.5 0 2.8.8 3.5 2 .7-1.2 2-2 3.5-2 2.2 0 4 1.7 4 4 0 3.5-3 6.2-7.5 9.2z" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#d63031" : ink) + '"/>';
      case "stars":
        return '<path d="M12 3.5l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.5l-5.1 2.7 1-5.7-4.1-4 5.7-.8z" fill="' + (mono ? "none" : "#f1c40f") + '" stroke="' + ink + '" stroke-width="1.2"/>';
      case "starsBlack":
        return '<path d="M12 3.5l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.5l-5.1 2.7 1-5.7-4.1-4 5.7-.8z" fill="' + ink + '"/>';
      case "trees":
        return '<path d="M12 3.5l6 7.5h-3l4 6H5l4-6H6z" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#2e7d32" : ink) + '"/><rect x="10.6" y="17" width="2.8" height="3.8" fill="' + (mono ? "currentColor" : "#6d4c41") + '"/>';
      case "snowflakes":
        return '<g stroke="' + (mono ? "currentColor" : ink === "#000000" ? "#2980b9" : ink) + '" stroke-width="1.6" stroke-linecap="round"><line x1="12" y1="3.5" x2="12" y2="20.5"/><line x1="3.5" y1="12" x2="20.5" y2="12"/><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></g><circle cx="12" cy="12" r="2.2" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#74b9ff" : ink) + '"/>';
      case "moons":
        return '<path d="M15.8 4.8a7.8 7.8 0 1 0 3.4 13.1 6.2 6.2 0 1 1-3.4-13.1z" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#f39c12" : ink) + '"/>';
      case "musicNotes":
        return '<path d="M9.5 16.5V7l8-2v9.5" fill="none" stroke="' + ink + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="7.4" cy="16.8" rx="2.8" ry="2" fill="' + ink + '"/><ellipse cx="15.4" cy="14.8" rx="2.8" ry="2" fill="' + ink + '"/>';
      case "diamondsGray":
        return '<path d="M12 4l7 8-7 8-7-8z" fill="' + (mono ? "currentColor" : ink === "#000000" ? "#7f8c8d" : ink) + '" stroke="' + (mono ? "currentColor" : "#333333") + '" stroke-width="0.9"/>';
      case "basicBlackDots":
        return '<circle cx="12" cy="12" r="5" fill="' + ink + '"/>';
      case "basicBlackSquares":
        return '<rect x="6" y="6" width="12" height="12" fill="' + ink + '"/>';
      case "basicBlackDashes":
        return '<rect x="3" y="9" width="18" height="6" rx="1" fill="' + ink + '"/>';
      case "chainLink":
        return '<rect x="4" y="8" width="10" height="8" rx="4" fill="none" stroke="' + ink + '" stroke-width="2"/><rect x="10" y="8" width="10" height="8" rx="4" fill="none" stroke="' + ink + '" stroke-width="2"/>';
      case "triangles":
        return '<path d="M12 4.5l8 14.5H4z" fill="' + ink + '"/>';
      default:
        return "";
    }
  }

  function artIcon(kind, label) {
    if (!kind || kind === "none") return "";
    const motif = artMotifBody(kind, "currentColor");
    if (!motif) return "";
    let body = "";
    for (let i = 0; i < 5; i += 1) {
      body += '<g transform="translate(' + (8 + i * 23) + ',2) scale(0.68)">' + motif + "</g>";
    }
    return svg(125, 20, body, label || "그림 테두리");
  }

  // 3x3 SVG frame for CSS `border-image` (`border-image-slice: 30; border-image-repeat: space`).
  function artFrameSvg(kind, color) {
    const motif = artMotifBody(kind, color);
    if (!motif) return "";
    let body = "";
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        if (row === 1 && col === 1) continue;
        body += '<g transform="translate(' + (col * 30 + 3) + "," + (row * 30 + 3) + ')">' + motif + "</g>";
      }
    }
    return '<svg xmlns="' + NS + '" viewBox="0 0 90 90" width="90" height="90">' + body + "</svg>";
  }

  function artBorderImageUrl(kind, color) {
    const markup = artFrameSvg(kind, color);
    return markup ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup) : "";
  }

  function styleIcon(set, value, label) {
    if (set === "doc") {
      if (!DOC_STYLES.some(([id]) => id === value)) return "";
      return svg(125, 20, docPattern(value), label || "선 스타일");
    }
    if (set === "docArt") return artIcon(value, label);
    if (set === "sheet") {
      if (!SHEET_STYLES.some(([id]) => id === value)) return "";
      return svg(82, 18, sheetPattern(value), label || "선 스타일");
    }
    if (set === "hwp") {
      if (!HWP_STYLES.some(([id]) => id === value)) return "";
      return svg(125, 20, hwpPattern(value), label || "테두리 종류");
    }
    if (set === "docWidth") {
      const idx = DOC_WIDTHS.indexOf(String(value));
      return idx < 0 ? "" : widthIcon(idx + 1, label || "선 두께");
    }
    if (set === "hwpWidth") {
      const idx = HWP_WIDTH_VALUES.indexOf(String(value));
      return idx < 0 ? "" : widthIcon(HWP_WIDTH_HEIGHTS[idx], label || "선 굵기");
    }
    if (set === "hwpPattern") return patternIcon(value, label || "무늬");
    if (set === "fillPattern") return fillPatternIcon(value, label || "무늬");
    return "";
  }

  function edgeIcon(kind) {
    const dotted = '<rect x="3" y="3" width="14" height="14" fill="none" stroke="currentColor" stroke-width="0.8" stroke-dasharray="0.8 1.5" opacity="0.55"/>';
    const strong = {
      t: '<line x1="3" y1="3" x2="17" y2="3" stroke="currentColor" stroke-width="2.2"/>',
      b: '<line x1="3" y1="17" x2="17" y2="17" stroke="currentColor" stroke-width="2.2"/>',
      l: '<line x1="3" y1="3" x2="3" y2="17" stroke="currentColor" stroke-width="2.2"/>',
      r: '<line x1="17" y1="3" x2="17" y2="17" stroke="currentColor" stroke-width="2.2"/>',
      v: '<line x1="10" y1="3" x2="10" y2="17" stroke="currentColor" stroke-width="2.2"/>',
      h: '<line x1="3" y1="10" x2="17" y2="10" stroke="currentColor" stroke-width="2.2"/>',
      du: '<line x1="4" y1="16" x2="16" y2="4" stroke="currentColor" stroke-width="2.2"/>',
      dd: '<line x1="4" y1="4" x2="16" y2="16" stroke="currentColor" stroke-width="2.2"/>',
    }[kind] || "";
    return '<svg viewBox="0 0 20 20" aria-hidden="true">' + dotted + strong + "</svg>";
  }

  // HWP cell background patterns: 7 reference tiles (none + 6 patterns) from `split_icon_pattern_hwp_*`.
  const HWP_PATTERNS = [
    ["p1", "무늬 없음"],
    ["p2", "가로 줄"],
    ["p3", "세로 줄"],
    ["p4", "대각선"],
    ["p5", "교차 대각선"],
    ["p6", "격자"],
    ["p7", "모눈"],
  ];

  function patternIcon(kind, label) {
    const box = '<rect x="6" y="4" width="70" height="28" fill="none" stroke="currentColor" stroke-width="1.2"/>';
    let body = "";
    if (kind === "p1") body = '<rect x="6" y="4" width="70" height="28" fill="none" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p2") body = box + '<path d="M6 12h70M6 24h70" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p3") body = box + '<path d="M18 4v28M30 4v28M42 4v28M54 4v28M66 4v28" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p4") body = box + '<path d="M6 28L34 4M20 32L64 4M44 32L76 10M60 32L76 20" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p5") body = box + '<path d="M6 28L34 4M20 32L64 4M44 32L76 10M60 32L76 20M6 4L34 32M20 0L64 32M44 0L76 22M60 0L76 12" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p6") body = box + '<path d="M6 12h70M6 24h70M18 4v28M30 4v28M42 4v28M54 4v28M66 4v28" stroke="currentColor" stroke-width="1.2"/>';
    else body = box + '<path d="M6 12h70M6 24h70M18 4v28M30 4v28M42 4v28M54 4v28M66 4v28M12 4l-6 8M24 4l-12 16M36 4l-12 16M48 4l-12 16M60 4l-12 16M72 4l-12 16M78 10l-6 8" stroke="currentColor" stroke-width="1"/>';
    return svg(82, 36, body, label || "무늬");
  }

  // Word paragraph/table shading patterns: the reference style menu shows 48 patterns plus none. The tiles are small
  // vector approximations of the same families (dots, checks, diagonals, stripes, waves, weave, bricks) so the dropdown
  // stays the same size as the reference.
  const FILL_PATTERNS = (() => {
    const list = [["none", "무늬 없음"]];
    const names = ["5%", "10%", "20%", "25%", "30%", "40%", "50%", "60%", "70%", "75%", "80%", "90%", "대각선", "역대각선", "가로 줄", "세로 줄", "격자", "교차", "물결", "체크", "벽돌", "망", "마름모", "바둑판"];
    for (let i = 1; i <= 48; i += 1) list.push(["f" + i, names[(i - 1) % names.length] + " " + i]);
    return list;
  })();

  function fillPatternIcon(kind, label) {
    if (kind === "none") return svg(48, 48, '<rect x="4" y="4" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.2"/>', label || "무늬 없음");
    const n = Number(String(kind).slice(1));
    const ink = "currentColor";
    const rect = '<rect x="3" y="3" width="42" height="42" fill="none" stroke="currentColor" stroke-width="1.2"/>';
    const grid = (count, size) => {
      let out = "";
      for (let y = 3; y < 45; y += size) for (let x = 3; x < 45; x += size) out += '<rect x="' + x + '" y="' + y + '" width="' + count + '" height="' + count + '" fill="' + ink + '"/>';
      return out;
    };
    if (n <= 12) return svg(48, 48, rect + grid(n <= 3 ? 1 : n <= 6 ? 1.6 : 2.2, n <= 2 ? 12 : n <= 5 ? 9 : n <= 8 ? 6 : 4.5), label || "무늬");
    if (n <= 24) {
      const step = n <= 16 ? 10 : 8;
      const d = n <= 16 ? 1 : n <= 20 ? 2 : 2.5;
      let out = "";
      for (let x = -44; x < 48; x += step) out += '<line x1="' + x + '" y1="45" x2="' + (x + 44) + '" y2="3" stroke="' + ink + '" stroke-width="' + d + '"/>';
      return svg(48, 48, rect + out, label || "무늬");
    }
    if (n <= 31) {
      const stripe = (horizontal, d, gap) => {
        let out = "";
        for (let v = 3; v < 45; v += d + gap) out += horizontal ? '<rect x="3" y="' + v + '" width="42" height="' + d + '" fill="' + ink + '"/>' : '<rect x="' + v + '" y="3" width="' + d + '" height="42" fill="' + ink + '"/>';
        return out;
      };
      if (n <= 27) return svg(48, 48, rect + stripe(n % 2 === 0, 2, 3), label || "무늬");
      if (n <= 31) return svg(48, 48, rect + stripe(true, 3, 4) + stripe(false, 3, 4), label || "무늬");
    }
    if (n <= 36) {
      let out = "";
      for (let y = 4; y < 46; y += 8) out += '<path d="M3 ' + y + ' q5 -4 10 0 t10 0 t10 0 t10 0" fill="none" stroke="' + ink + '" stroke-width="1.8"/>';
      return svg(48, 48, rect + out, label || "무늬");
    }
    if (n <= 42) {
      let out = "";
      for (let y = 3; y < 45; y += 9) out += '<line x1="3" y1="' + y + '" x2="45" y2="' + y + '" stroke="' + ink + '" stroke-width="1.4"/><line x1="' + (n % 2 ? 7 : 11) + '" y1="' + y + '" x2="' + (n % 2 ? 7 : 11) + '" y2="' + (y + 9) + '" stroke="' + ink + '" stroke-width="1.4"/>';
      return svg(48, 48, rect + out, label || "무늬");
    }
    let out = "";
    for (let i = 0; i < 6; i += 1) out += '<rect x="' + (3 + i * 7) + '" y="3" width="7" height="21" fill="' + (i % 2 ? ink : "none") + '" stroke="' + ink + '" stroke-width="1"/><rect x="' + (3 + i * 7) + '" y="24" width="7" height="21" fill="' + (i % 2 ? "none" : ink) + '" stroke="' + ink + '" stroke-width="1"/>';
    return svg(48, 48, rect + out, label || "무늬");
  }

  function fillPatternCss(kind, color) {
    if (!kind || kind === "none") return "";
    const c = "#" + (color || "000000");
    const n = Number(String(kind).slice(1));
    if (!Number.isFinite(n)) return "";
    if (n <= 12) return "radial-gradient(" + c + " 12%, transparent 13%)";
    if (n <= 24) return "repeating-linear-gradient(45deg, " + c + " 0 12%, transparent 12% 24%)";
    if (n <= 27) return "repeating-linear-gradient(0deg, " + c + " 0 10%, transparent 10% 22%)";
    if (n <= 31) return "repeating-linear-gradient(0deg, " + c + " 0 8%, transparent 8% 20%), repeating-linear-gradient(90deg, " + c + " 0 8%, transparent 8% 20%)";
    if (n <= 36) return "repeating-radial-gradient(circle at 30% 30%, transparent 0 28%, " + c + " 29% 32%, transparent 33% 60%)";
    if (n <= 42) return "repeating-linear-gradient(0deg, " + c + " 0 6%, transparent 6% 22%), repeating-linear-gradient(90deg, " + c + " 0 6%, transparent 6% 22%)";
    return "repeating-conic-gradient(" + c + " 0 25%, transparent 0 50%)";
  }

  // Builds an SVG element from our own generated markup without HTML sinks: only our fixed tags and attributes appear.
  function elementFromMarkup(doc, markup) {
    const root = doc.createElementNS(NS, "svg");
    const stack = [root];
    const tagRe = /<(\/?)([a-zA-Z][\w:-]*)([^>]*)>/g;
    let match;
    while ((match = tagRe.exec(markup))) {
      const closing = match[1] === "/";
      const tag = match[2];
      const attrs = match[3] || "";
      if (closing) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      if (!stack[0].__root) {
        // first tag is the svg root; copy only the fixed root attributes our markup emits
        const rootAttrs = /([\w:-]+)="([^"]*)"/g;
        let rm;
        while ((rm = rootAttrs.exec(attrs))) {
          if (ROOT_ATTRIBUTES.has(rm[1])) root.setAttribute(rm[1], rm[2]);
        }
        root.__root = true;
        continue;
      }
      const node = doc.createElementNS(NS, tag);
      const attrRe = /([\w:-]+)="([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(attrs))) node.setAttribute(am[1], am[2]);
      stack[stack.length - 1].appendChild(node);
      if (!/\/\s*$/.test(attrs)) stack.push(node);
    }
    return root;
  }

  function element(doc, set, value, label) {
    const markup = styleIcon(set, value, label);
    return markup ? elementFromMarkup(doc, markup) : null;
  }

  host.__CONSORSOFFICE_BORDER_STYLES__ = {
    fillPatternCss,
    element,
    elementFromMarkup,
    DOC_STYLES,
    SHEET_STYLES,
    HWP_STYLES,
    DOC_WIDTHS,
    HWP_WIDTH_VALUES,
    HWP_WIDTH_LABELS,
    HWP_PATTERNS,
    FILL_PATTERNS,
    PAGE_BORDER_ARTS,
    artFrameSvg,
    artBorderImageUrl,
    markup: styleIcon,
    edgeIcon,
    patternIcon,
    fillPatternIcon,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
