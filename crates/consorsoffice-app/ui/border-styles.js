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

  // Repeating decorative art (picture) borders matching all 164 standard ECMA-376 ST_Border art values in
  // official reference dropdown order (1..164, PD-1101, PD-1131). Pure original vector SVG geometry.
  const F_BAND = 1;
  const F_COLOR = 2;
  const P = (d, f, s, sw) => '<path d="' + d + '" fill="' + (f || "none") + '"' + (s ? ' stroke="' + s + '" stroke-width="' + (sw || 1.2) + '" stroke-linejoin="round" stroke-linecap="round"' : "") + "/>";
  const R = (x, y, w, h, f, s, sw) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + (f || "none") + '"' + (s ? ' stroke="' + s + '" stroke-width="' + (sw || 1) + '"' : "") + "/>";
  const C = (cx, cy, r, f, s, sw) => '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + (f || "none") + '"' + (s ? ' stroke="' + s + '" stroke-width="' + (sw || 1) + '"' : "") + "/>";
  const E = (cx, cy, rx, ry, f, s, sw) => '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + rx + '" ry="' + ry + '" fill="' + (f || "none") + '"' + (s ? ' stroke="' + s + '" stroke-width="' + (sw || 1) + '"' : "") + "/>";
  const L = (x1, y1, x2, y2, s, sw) => '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + s + '" stroke-width="' + (sw || 1.2) + '" stroke-linecap="round"/>';
  const STAR5 = "M12 3l2.6 5.4 6 .8-4.3 4.2 1 6L12 16.5 6.7 19.4l1-6L3.4 9.2l6-.8z";
  const HEART = "M12 19.8C7.2 16.6 4 13.8 4 10c0-2.5 2-4.4 4.3-4.4 1.6 0 3 .9 3.7 2.2.7-1.3 2.1-2.2 3.7-2.2C18 5.6 20 7.5 20 10c0 3.8-3.2 6.6-8 9.8z";

  // Each entry: [ecma376WireName, koAccessibleLabel, flags (F_BAND | F_COLOR), (ink, bg, mid) => svgBodyIn24x24].
  const ART_CATALOG = [
    // 1..20: fruit, bakery, party, trees, balloons, hearts, stars, sun
    ["apples", "사과", F_COLOR, () =>
      P("M12 7.5c-4.5-1.5-7.5 2-7 6.5.4 3.8 3.2 6.5 5.4 6.5 1 0 1.3-.5 1.6-.5s.6.5 1.6.5c2.2 0 5-2.7 5.4-6.5.5-4.5-2.5-8-7-6.5z", "#c81e1e", "#7f1d1d", 0.8)
      + P("M8.8 10.5c-.9 1.2-1 2.8-.6 4", "none", "#fca5a5", 1.1)
      + P("M12 7.4c.2-2.2 1.4-3.6 2.8-4", "none", "#5c3317", 1.5)
      + E(15.2, 5.5, 2.7, 1.3, "#2e7d32")],
    ["mapleMuffins", "메이플 머핀", F_COLOR, () =>
      P("M6 12h12l-1.8 8.5H7.8z", "#a04000", "#4a1c00", 1)
      + L(9.5, 12.5, 10, 20, "#5c2600", 0.9) + L(12, 12.5, 12, 20, "#5c2600", 0.9) + L(14.5, 12.5, 14, 20, "#5c2600", 0.9)
      + P("M4.5 12.5C4.5 7 7.8 4.5 12 4.5s7.5 2.5 7.5 8z", "#f59e0b", "#78350f", 1)
      + C(9, 8.5, 1.1, "#dc2626") + C(13.5, 7.5, 1.1, "#b45309") + C(15.5, 10, 1, "#dc2626")],
    ["cakeSlice", "케이크 조각", F_COLOR, () =>
      P("M4 15.5L12 5.5l8 5.2v6.8l-8 3z", "#ffffff", "#1f2937", 1.1)
      + P("M4 15.5l8-10 8 5.2-8 4.8z", "#f472b6", "#1f2937", 0.9)
      + P("M4 17.2l8 3.3v-1.7l-8-3.3z", "#1f2937")
      + P("M12 15.5l8-4.8v2.2l-8 4.8z", "#1f2937")
      + C(13, 8.2, 1.8, "#e11d48", "#1f2937", 0.7)],
    ["candyCorn", "캔디 콘", F_COLOR, () =>
      P("M6 4l3.5 7.5h-7z", "#facc15", "#1f2937", 0.8) + P("M6 4l2.2 4.8H3.8z", "#f97316") + P("M6 4l1.1 2.4H4.9z", "#ffffff")
      + P("M17.5 5l3.5 7.5h-7z", "#facc15", "#1f2937", 0.8) + P("M17.5 5l2.2 4.8h-4.4z", "#f97316") + P("M17.5 5l1.1 2.4h-2.2z", "#ffffff")
      + P("M11.5 12.5l3.5 7.5H8z", "#facc15", "#1f2937", 0.8) + P("M11.5 12.5l2.2 4.8H9.3z", "#f97316") + P("M11.5 12.5l1.1 2.4h-2.2z", "#ffffff")],
    ["iceCreamCones", "아이스크림 콘", F_COLOR, () =>
      P("M8 10.5h8L12 21.5z", "#b45309", "#451a03", 1)
      + L(9.5, 13.5, 14.5, 13.5, "#78350f", 0.7) + L(10.5, 16.5, 13.5, 16.5, "#78350f", 0.7)
      + C(12, 8.2, 4.3, "#f472b6", "#451a03", 0.9)
      + E(12, 6.2, 3.2, 2.2, "#fde047", "#451a03", 0.7)],
    ["champagneBottle", "샴페인 병", F_COLOR, () =>
      P("M4.5 17.5l7.5-7.5 2.5-3.5 2 2-3.5 2.5-7.5 7.5z", "#15803d", "#052e16", 0.9)
      + P("M12 10l2.5-3.5 2 2-3.5 2.5z", "#eab308", "#713f12", 0.7)
      + C(18.5, 5, 1.3, "#facc15") + C(16.5, 3.5, 1, "#f472b6") + C(20.5, 7, 1, "#38bdf8") + L(16.5, 6.5, 19.5, 3.5, "#f59e0b", 1)],
    ["partyGlass", "파티 잔", F_COLOR, () =>
      P("M6 5h12l-5.2 7.5v5.5h3v1.5H8.2V18h3v-5.5z", "#1f2937", "#1f2937", 0.8)
      + P("M7.5 6.2h9L12 11.8z", "#dc2626")
      + L(13.5, 8.5, 18, 3.5, "#1f2937", 1) + C(14.8, 7.2, 1.4, "#ef4444")],
    ["christmasTree", "크리스마스 트리", F_COLOR, () =>
      R(10.5, 18.2, 3, 3.2, "#78350f")
      + P("M12 3l4.5 5.2h-2.2l4.2 5.2h-2.5l4.5 5.4H3.5l4.5-5.4H5.5l4.2-5.2H7.5z", "#15803d", "#052e16", 0.8)],
    ["trees", "나무", F_COLOR, () =>
      R(10.8, 17.8, 2.4, 3.8, "#7c2d12")
      + P("M12 2.5l4 6.2h-1.8l3.6 5.4h-2l3.4 4.5H4.8l3.4-4.5h-2l3.6-5.4H8z", "#166534", "#052e16", 0.9)],
    ["palmsColor", "컬러 야자수", F_COLOR, () =>
      P("M11.5 21c-.5-4.5 0-8.5 1-11.5", "none", "#854d0e", 2.4)
      + P("M12.5 9.5C9 7 5.5 7.5 4 10M12.5 9.5C9.5 5.5 6.5 4.8 4.5 6.5M12.5 9.5c2.5-3.5 5.5-4.2 7.5-2.5M12.5 9.5c3.5-2.2 6.5-1.5 7.5 1M12.5 9.5c-.5-3.2.5-5 2-5.8M12.5 9.5c-2.5 1.2-4.5 2.5-5.5 4.2", "none", "#16a34a", 1.9)],
    ["balloons3Colors", "삼색 풍선", F_COLOR, () =>
      E(8, 8.5, 3.8, 4.6, "#3b82f6", "#1e3a8a", 0.7)
      + E(15.5, 7.5, 3.6, 4.4, "#ef4444", "#7f1d1d", 0.7)
      + E(12, 11.5, 3.6, 4.4, "#f59e0b", "#78350f", 0.7)
      + P("M8 13.1c.5 3 2.5 5 4 8M15.5 11.9c-.5 3-1.5 5.5-2.5 9M12 15.9c0 2 .5 3.5 1 5.2", "none", "#475569", 0.9)],
    ["balloonsHotAir", "열기구", F_COLOR, () =>
      P("M12 3c-4.5 0-7 3.2-6.5 7 .5 3.2 2.8 5.4 4.2 7h4.6c1.4-1.6 3.7-3.8 4.2-7 .5-3.8-2-7-6.5-7z", "#3b82f6", "#1e293b", 0.9)
      + P("M12 3c-2.2 0-3.2 3.2-3 7 .2 3.2 1.2 5.4 1.8 7h2.4c.6-1.6 1.6-3.8 1.8-7 .2-3.8-.8-7-3-7z", "#a855f7")
      + P("M12 3c-.9 0-1.2 3.2-1.1 7 .1 3.2.4 5.4.6 7h1c.2-1.6.5-3.8.6-7 .1-3.8-.2-7-1.1-7z", "#facc15")
      + R(10, 18.2, 4, 2.8, "#92400e", "#451a03", 0.8)
      + L(10.5, 17, 10.5, 18.2, "#451a03", 0.7) + L(13.5, 17, 13.5, 18.2, "#451a03", 0.7)],
    ["partyFavor", "파티 나팔", F_COLOR, () =>
      P("M4 17l13-12 2.5 2.5L7.5 19.5z", "#be185d", "#111827", 1.1)
      + P("M9 12.5l3.5 3.5M12.5 9l3.5 3.5", "none", "#111827", 1.2)
      + P("M17.5 5.5c2-1 3 .5 1.5 2.5s.5 3.5 2 2.5", "none", "#111827", 1.3)],
    ["confettiStreamers", "색종이 테이프", F_COLOR, () =>
      P("M4 18c2-5 5-2 6-7s4-2 5-7", "none", "#2563eb", 1.8)
      + P("M8 20c3-4 2-7 6-9s4-4 6-6", "none", "#9333ea", 1.5)
      + C(6, 7, 1.3, "#eab308") + C(18, 16, 1.3, "#ef4444") + R(12, 14, 2.4, 2.4, "#22c55e") + R(15, 5, 2, 2, "#f97316")],
    ["hearts", "하트", F_COLOR, () =>
      P(HEART, "#dc2626", "#991b1b", 0.7) + C(8.5, 9.2, 1.1, "#fca5a5")],
    ["heartBalloon", "하트 풍선", F_COLOR, () =>
      P("M12 15.8c-3.5-2.4-6-4.5-6-7.4 0-2 1.5-3.4 3.3-3.4 1.3 0 2.2.7 2.7 1.7.5-1 1.4-1.7 2.7-1.7 1.8 0 3.3 1.4 3.3 3.4 0 2.9-2.5 5-6 7.4z", "#e11d48", "#881337", 0.8)
      + P("M12 15.8l-1.2 1.6h2.4z", "#e11d48")
      + P("M12 17.4c-.6 1.6 1 2.4 0 4.2", "none", "#1f2937", 1.1)],
    ["stars3d", "입체 별", F_COLOR, () =>
      P(STAR5, "#facc15", "#713f12", 0.9)
      + P("M12 3v9.2l2.6-3.8zM12 12.2l8.6-3-4.3 4.2zM12 12.2l5.3 7.2L12 16.5zM12 12.2l-5.3 7.2 1-6z", "#ca8a04")],
    ["starsShadowed", "그림자 별", F_COLOR, () =>
      '<g transform="translate(1.8,1.8)">' + P(STAR5, "#9ca3af") + "</g>"
      + P(STAR5, "#fde047", "#713f12", 0.9)],
    ["stars", "별", F_COLOR, () =>
      P(STAR5, "#fde047", "#1f2937", 1.1)],
    ["sun", "태양", F_COLOR, () =>
      P("M12 2l1.8 3.6 3.8-1.4-.4 4 4 .4-2.2 3.4 2.2 3.4-4 .4.4 4-3.8-1.4L12 22l-1.8-3.6-3.8 1.4.4-4-4-.4L5 12 2.8 8.6l4-.4-.4-4 3.8 1.4z", "#f59e0b", "#7c2d12", 0.8)
      + C(12, 12, 4.6, "#fde047", "#d97706", 0.8)],
    // 21..41: earth, people, stationery, clocks, celebration, creatures, flowers
    ["earth2", "지구 2", F_COLOR, () =>
      C(12, 12, 8.5, "#38bdf8", "#0f172a", 1)
      + P("M8 6.5c2 1 3 3 2 5s-3 3.5-2 6c-2-1.5-3.5-4-3.5-6.5S6 7.5 8 6.5zM14 5.5c2.5 1 4.5 3.5 4.2 6.5-.2 2.2-1.8 4-3.2 4.5-.8-2-.5-4.5-1.5-5.5s-1.5-3.5.5-5.5z", "#22c55e")
      + E(12, 12, 4.2, 8.5, "none", "#0f172a", 0.7) + L(3.5, 12, 20.5, 12, "#0f172a", 0.7)],
    ["earth1", "지구 1", F_COLOR, () =>
      C(12, 12, 8.5, "#06b6d4", "#0f172a", 1)
      + P("M6.5 7.5c2.2-.8 4.8.5 5 2.5.2 1.8-2 2.2-2.2 4-.2 1.5 1.2 2.8.2 4.5-3-1-5.5-3.8-5.5-7 0-1.6.9-3.1 2.5-4zM14.5 7c2.2.8 4.2 2.8 4.5 5.5-1.5 1-3 .5-4-.5s-2-3.5-.5-5z", "#4ade80")],
    ["peopleHats", "모자 쓴 사람", F_COLOR, () =>
      P("M7.5 6.8h9L12 3.2z", "#2563eb", "#1e293b", 0.8)
      + C(12, 8.5, 2.2, "#fde68a", "#1e293b", 0.8)
      + P("M6 12l6-1 6-2-2 3.5-2 1v6.5h-4v-6.5l-2-1z", "#facc15", "#1e293b", 0.9)],
    ["sombrero", "솜브레로", F_COLOR, () =>
      E(12, 15.2, 9.5, 3.2, "#f5d0a9", "#1f2937", 1)
      + P("M8 14.5c.8-4.5 2.2-7 4-7s3.2 2.5 4 7z", "#eab308", "#1f2937", 1)
      + P("M8.2 13.8c2.2.8 5.4.8 7.6 0", "none", "#dc2626", 1.8)],
    ["pencils", "연필", F_COLOR, () =>
      P("M4.5 6.5l2.5-2.5 12 12-1 3.5-3.5-1z", "#facc15", "#1f2937", 0.9)
      + P("M4.5 6.5l2.5-2.5 2.2 2.2-2.5 2.5z", "#f472b6", "#1f2937", 0.8)
      + P("M17.5 17.5l2 2-3.5-1z", "#1f2937")],
    ["packages", "선물 상자", F_COLOR, () =>
      R(5, 6, 14, 13, "#b45309", "#451a03", 1.1)
      + R(10.6, 6, 2.8, 13, "#dc2626") + R(5, 11.1, 14, 2.8, "#dc2626")
      + P("M9 6c0-2 2.5-2.5 3 0 .5-2.5 3-2 3 0", "none", "#dc2626", 1.4)],
    ["clocks", "시계", F_COLOR, () =>
      C(12, 12, 8.2, "#fef3c7", "#374151", 1.6)
      + C(12, 12, 6.2, "#ffffff", "#6b7280", 0.7)
      + L(12, 12, 9.2, 9.2, "#111827", 1.4) + L(12, 12, 15.8, 10, "#111827", 1.1) + C(12, 12, 1, "#111827")],
    ["firecrackers", "폭죽", F_COLOR, () =>
      R(8.5, 9, 7, 11.5, "#dc2626", "#7f1d1d", 0.9)
      + R(8.5, 11, 7, 1.4, "#facc15") + R(8.5, 17, 7, 1.4, "#facc15")
      + P("M12 9V6", "none", "#1f2937", 1.2)
      + P("M12 3l1 2.2 2.3-.5-1.5 1.8 1.5 1.7-2.3-.4L12 9.5l-1-1.7-2.3.4 1.5-1.7-1.5-1.8 2.3.5z", "#facc15", "#ea580c", 0.7)],
    ["rings", "고리", F_COLOR, () =>
      C(12, 12, 8.2, "#facc15", "#111827", 1.1)
      + P("M12 12L12 3.8A8.2 8.2 0 0 1 19.1 7.9zM12 12l7.1 4.1A8.2 8.2 0 0 1 12 20.2zM12 12L4.9 16.1A8.2 8.2 0 0 1 4.9 7.9z", "#111827")
      + C(12, 12, 2.2, "#facc15", "#111827", 0.8)],
    ["mapPins", "지도 핀", F_COLOR, () =>
      L(13.5, 13, 19.5, 19.5, "#475569", 1.3)
      + C(10, 9.5, 5.2, "#dc2626", "#7f1d1d", 0.9)
      + C(8.4, 7.8, 1.4, "#fca5a5")],
    ["confetti", "색종이 조각", F_COLOR, () =>
      P("M5 14l4.5-1.5 5-8 4.5 2.5-5.5 11.5-5-1.5z", "#22c55e", "#14532d", 1)],
    ["creaturesButterfly", "나비", F_COLOR, () =>
      P("M12 12C9 6 3.5 5 3.5 9.5c0 2.5 2.5 3.5 4.5 3.2-2.2 1-3.2 3.2-1.8 5 1.5 1.8 4.5.2 5.8-3.2z", "#9333ea", "#1f2937", 0.8)
      + P("M12 12c3-6 8.5-7 8.5-2.5 0 2.5-2.5 3.5-4.5 3.2 2.2 1 3.2 3.2 1.8 5-1.5 1.8-4.5.2-5.8-3.2z", "#9333ea", "#1f2937", 0.8)
      + C(7.5, 9.5, 1.8, "#f97316") + C(16.5, 9.5, 1.8, "#f97316")
      + C(8.5, 15.2, 1.2, "#facc15") + C(15.5, 15.2, 1.2, "#facc15")
      + E(12, 12.5, 1.1, 4.5, "#1f2937")],
    ["creaturesLadyBug", "무당벌레", F_COLOR, () =>
      E(12, 13.5, 5.5, 6.2, "#dc2626", "#111827", 1)
      + C(12, 6.8, 2.8, "#111827")
      + L(12, 7.5, 12, 19.5, "#111827", 1.1)
      + C(9.5, 11.5, 1.1, "#111827") + C(14.5, 11.5, 1.1, "#111827") + C(9.8, 15.5, 1.1, "#111827") + C(14.2, 15.5, 1.1, "#111827")
      + L(5, 10, 7, 11, "#111827", 1) + L(19, 10, 17, 11, "#111827", 1) + L(4.5, 14, 6.5, 14, "#111827", 1) + L(19.5, 14, 17.5, 14, "#111827", 1)],
    ["creaturesFish", "물고기", F_COLOR, () =>
      P("M3.5 12l5-6.5c4-1 8 1.5 11.5 6.5-3.5 5-7.5 7.5-11.5 6.5z", "#f97316", "#1e293b", 0.9)
      + P("M7.5 6.2h2.6v11.6H7.5zM12.2 6.8h2.6v10.4h-2.6z", "#1e3a8a")
      + P("M19 12l3-3.5v7z", "#1e3a8a")
      + C(6.2, 11, 1, "#ffffff")],
    ["birdsFlight", "나는 새", F_COLOR, () =>
      P("M3 8.5c4 1 6.8 3.2 8.5 5.5C13 9.5 15.8 6 20.5 4.5c-2.5 3.5-4.5 7.5-6 11.5l3.5 2.5-5.5-.5-2.5 2-1-3.5c-2.5-2.5-4.5-5-6-8z", "#1e3a8a")],
    ["scaredCat", "놀란 고양이", F_COLOR, () =>
      P("M5 19v-5.5c0-3 2.5-5 5.5-4.5 2.5.4 4.5 2.5 5 5.5V19h-2v-3.5h-6.5V19z", "#111827")
      + C(16.8, 11.2, 2.6, "#111827")
      + P("M14.8 9.2l-.5-2.7 2.2 1.8zM18.6 9.2l.8-2.7-2.2 1.8z", "#111827")
      + P("M5.8 12.5C4 9.5 4.5 5.5 7.5 5", "none", "#111827", 1.8)],
    ["bats", "박쥐", F_COLOR, () =>
      P("M2 9.5c3 0 5.2 1.5 7 3.2 1-1.5 1.8-2.8 3-2.8s2 1.3 3 2.8c1.8-1.7 4-3.2 7-3.2-1.5 3-3.5 5.5-5.5 6.5-1.2-1.5-2.5-1-4.5 0-2-1-3.3-1.5-4.5 0-2-1-4-3.5-5.5-6.5z", "#111827")
      + P("M10.5 10.5l.4-2.3 1.1 1.5 1.1-1.5.4 2.3z", "#111827")],
    ["flowersRoses", "장미", F_COLOR, () =>
      E(7.5, 16, 4.2, 2.2, "#22c55e", "#14532d", 0.7) + E(16.5, 16, 4.2, 2.2, "#22c55e", "#14532d", 0.7)
      + C(12, 11, 5.5, "#d946ef", "#701a75", 0.9)
      + P("M9.5 10.5c.8-2 4.2-2 5 0 .6 1.5-.8 3-2.5 3-1.5 0-2.2-1-1.8-2 .3-.8 1.5-.8 1.8 0", "none", "#fdf4ff", 1.2)],
    ["flowersRedRose", "붉은 장미", F_COLOR, () =>
      P("M4 17l5-5 4 5zM20 17l-5-5-4 5z", "#15803d", "#052e16", 0.7)
      + C(12, 11, 5.4, "#dc2626", "#7f1d1d", 0.9)
      + C(12, 11, 2.1, "#facc15", "#991b1b", 0.7)],
    ["poinsettias", "포인세티아", F_COLOR, () =>
      P("M12 2l2.5 6 6.5-1-4 5 4 5-6.5-1L12 22l-2.5-6L3 17l4-5-4-5 6.5 1z", "#16a34a")
      + P("M12 3.5l2 5.5 5.8-1.5-3.8 4.5 3.8 4.5-5.8-1.5L12 20.5l-2-5.5-5.8 1.5L8 12 4.2 7.5 10 9z", "#dc2626", "#7f1d1d", 0.6)
      + C(12, 12, 2, "#facc15")],
    ["holly", "호랑가시나무", F_COLOR, () =>
      P("M12 12c-3-4-7-4-9-1 2 1.5 2 3.5 0 5 3 .5 6.5-.5 9-4zM12 12c3-4 7-4 9-1-2 1.5-2 3.5 0 5-3 .5-6.5-.5-9-4z", "#15803d", "#052e16", 0.8)
      + C(12, 11, 1.8, "#dc2626") + C(10.2, 13.5, 1.7, "#dc2626") + C(13.8, 13.5, 1.7, "#dc2626")],
    // 42..64: floral bands, color art-deco/geometric bands, pushpin notes
    ["flowersTiny", "작은 꽃", F_BAND | F_COLOR, (k) =>
      L(0, 9.5, 24, 9.5, k, 0.8) + L(0, 14.5, 24, 14.5, k, 0.8)
      + C(6, 12, 1.6, "#dc2626") + C(18, 12, 1.6, "#dc2626") + C(12, 12, 1.1, "#16a34a")],
    ["flowersPansy", "팬지", 0, (k, bg) =>
      C(9, 9, 4, k) + C(15, 9, 4, k) + C(12, 14, 4.4, k)
      + C(12, 11.2, 2.2, bg) + C(12, 11.2, 1, k)
      + P("M5 19c2-2 4.5-2 7 0 2.5-2 5-2 7 0", "none", k, 1.5)],
    ["flowersModern2", "모던 꽃 2", F_BAND, (k, bg) =>
      R(0, 7, 24, 10, k)
      + P("M4 12l4-3.5 4 3.5-4 3.5zM12 12l4-3.5 4 3.5-4 3.5z", bg)
      + C(8, 12, 1.4, k) + C(16, 12, 1.4, k)],
    ["flowersModern1", "모던 꽃 1", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + C(12, 12, 6.2, bg) + C(12, 12, 2.4, k)
      + L(12, 5.8, 12, 18.2, k, 1) + L(5.8, 12, 18.2, 12, k, 1)
      + L(7.6, 7.6, 16.4, 16.4, k, 0.9) + L(16.4, 7.6, 7.6, 16.4, k, 0.9)
      + C(12, 12, 2, bg) + C(12, 12, 1, k)],
    ["whiteFlowers", "흰 꽃", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + P("M0 15c5-6 10 4 15-3s6-2 9 2", "none", bg, 1.1)
      + C(7, 9, 2.8, bg) + C(7, 9, 1, k)
      + C(17.5, 14.5, 2.8, bg) + C(17.5, 14.5, 1, k)],
    ["vine", "덩굴", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M0 12c4-5 8-5 12 0s8 5 12 0", "none", bg, 1.5)
      + E(6, 8, 2.6, 1.3, bg) + E(18, 16, 2.6, 1.3, bg)],
    ["flowersDaisies", "데이지", 0, (k, bg) =>
      L(12, 4, 12, 20, k, 2) + L(4, 12, 20, 12, k, 2) + L(6.3, 6.3, 17.7, 17.7, k, 1.8) + L(17.7, 6.3, 6.3, 17.7, k, 1.8)
      + C(12, 12, 2.8, bg, k, 1.1)],
    ["flowersBlockPrint", "판화 꽃", 0, (k, bg) =>
      R(4, 4, 16, 16, k, k, 1)
      + C(9.5, 9.5, 2.8, bg) + C(14.5, 9.5, 2.8, bg) + C(9.5, 14.5, 2.8, bg) + C(14.5, 14.5, 2.8, bg)
      + C(12, 12, 1.8, k)],
    ["decoArchColor", "컬러 데코 아치", F_BAND | F_COLOR, () =>
      R(0, 3, 24, 5, "#0d9488") + R(0, 8, 24, 8, "#6b21a8") + R(0, 16, 24, 5, "#0d9488")
      + L(0, 8, 24, 8, "#111827", 0.9) + L(0, 16, 24, 16, "#111827", 0.9)],
    ["fans", "부채", F_BAND | F_COLOR, () =>
      R(0, 3, 24, 18, "#a78bfa", "#4c1d95", 0.9)
      + P("M2 20A10 10 0 0 1 22 20z", "#dc2626", "#111827", 0.9)
      + P("M5.5 20A6.5 6.5 0 0 1 18.5 20z", "#facc15")
      + L(12, 20, 12, 10, "#111827", 0.8) + L(12, 20, 6, 12.5, "#111827", 0.8) + L(12, 20, 18, 12.5, "#111827", 0.8)],
    ["film", "필름", F_BAND | F_COLOR, () =>
      R(0, 3, 24, 18, "#22c55e", "#14532d", 0.8)
      + R(2, 7.5, 8.5, 9, "#111827") + R(13.5, 7.5, 8.5, 9, "#111827")
      + R(3, 4.5, 2.2, 1.8, "#111827") + R(9, 4.5, 2.2, 1.8, "#111827") + R(15, 4.5, 2.2, 1.8, "#111827") + R(20, 4.5, 2.2, 1.8, "#111827")
      + R(3, 17.7, 2.2, 1.8, "#111827") + R(9, 17.7, 2.2, 1.8, "#111827") + R(15, 17.7, 2.2, 1.8, "#111827") + R(20, 17.7, 2.2, 1.8, "#111827")],
    ["lightning1", "번개 1", F_BAND | F_COLOR, () =>
      R(0, 4, 24, 16, "#22d3ee", "#0e7490", 0.8)
      + P("M14 5L7.5 13h4.5l-2 6L16.5 11H12z", "#facc15", "#713f12", 0.8)],
    ["compass", "나침반", F_COLOR, () =>
      P("M12 2.5l2.5 5 5.5-.5-3 4.8 3 4.8-5.5-.5L12 21.5l-2.5-5-5.5.5 3-4.8-3-4.8 5.5.5z", "#ef4444", "#111827", 0.9)
      + C(12, 12, 2.1, "#ffffff", "#111827", 0.7)],
    ["doubleD", "더블 D", F_BAND | F_COLOR, () =>
      R(0, 3, 24, 18, "#111827")
      + P("M2 7h9c2.5 0 2.5 10 0 10H2zM22 7h-9c-2.5 0-2.5 10 0 10h9z", "none", "#f97316", 2.2)
      + P("M4 9.5h6c1.5 0 1.5 5 0 5H4zM20 9.5h-6c-1.5 0-1.5 5 0 5h6z", "none", "#ffffff", 1.1)],
    ["classicalWave", "고전 물결", F_BAND | F_COLOR, () =>
      P("M0 16h4V7h8v9h4V7h8", "none", "#1d4ed8", 2.2)
      + L(0, 18.5, 24, 18.5, "#1d4ed8", 1.1)],
    ["shadowedSquares", "그림자 사각형", F_BAND | F_COLOR, () =>
      R(4, 6, 14, 14, "#1e3a8a") + R(7, 9, 11, 11, "#ffffff", "#1e3a8a", 1.1)],
    ["twistedLines1", "꼬인 선 1", F_BAND | F_COLOR, () =>
      L(0, 8, 24, 8, "#1e3a8a", 1) + R(0, 10.2, 24, 3.6, "#1e3a8a") + L(0, 16, 24, 16, "#1e3a8a", 1)],
    ["waveline", "물결 띠", F_BAND | F_COLOR, () =>
      R(0, 5, 24, 14, "#111827")
      + P("M0 12c4-4.5 8-4.5 12 0s8 4.5 12 0", "none", "#fef08a", 3.2)
      + L(0, 6.5, 24, 6.5, "#fef08a", 0.8) + L(0, 17.5, 24, 17.5, "#fef08a", 0.8)],
    ["quadrants", "사분면", F_BAND | F_COLOR, () =>
      R(0, 3, 24, 18, "#111827")
      + R(2.5, 5.5, 8.5, 13, "none", "#facc15", 1.6)
      + R(13, 5.5, 8.5, 13, "none", "#facc15", 1.6)],
    ["checkedBarColor", "컬러 체크 막대", F_BAND | F_COLOR, () =>
      R(0, 5, 12, 14, "#ea580c", "#111827", 1)
      + R(12, 5, 12, 14, "#0891b2", "#111827", 1)
      + L(0, 7.5, 24, 7.5, "#111827", 1.2) + L(0, 16.5, 24, 16.5, "#111827", 1.2)],
    ["swirligig", "소용돌이", F_BAND | F_COLOR, () =>
      R(0, 6, 24, 12, "#581c87")
      + P("M6 12c0-2.5 3.5-2.5 3.5 0s-4.5 3.5-5.5 0M18 12c0-2.5 3.5-2.5 3.5 0s-4.5 3.5-5.5 0", "none", "#ffffff", 1.2)],
    ["pushPinNote1", "압정 메모 1", F_BAND, (k) =>
      L(0, 12, 24, 12, k, 1.3)],
    ["pushPinNote2", "압정 메모 2", F_BAND, (k) =>
      L(0, 10.5, 24, 10.5, k, 1) + L(0, 13.5, 24, 13.5, k, 1)],
    // 65..88: monochrome pictorials
    ["pumpkin1", "호박", 0, (k, bg) =>
      E(12, 13.5, 7.8, 6.2, bg, k, 1.3)
      + E(12, 13.5, 4, 6.2, "none", k, 0.9)
      + P("M11 7.5l.6-3.2 2 .5-1 2.7z", k)
      + P("M8.8 11.5l1.5 1.8H7.5zM15.2 11.5l1.5 1.8h-2.8zM8.5 15.8c2 1.8 5 1.8 7 0", k, k, 0.8)],
    ["eggsBlack", "검은 달걀", 0, (k, bg) =>
      E(12, 12.5, 6, 7.5, bg, k, 1.3)
      + P("M6.3 13l2.8-2.2 2.9 2.2 2.9-2.2 2.8 2.2v3.2c-1 2.4-3.2 3.8-5.7 3.8s-4.7-1.4-5.7-3.8z", k)],
    ["cup", "큐피드", 0, (k, bg) =>
      C(14.5, 7.5, 2.2, bg, k, 1.1)
      + P("M13 10l-4 5.5 4.5 1.5-2.5 4M11 11C7.5 8.5 5 6.5 4.5 9c-.3 1.5 2 3 4.5 3.5", "none", k, 1.3)
      + P("M16.5 9.5c2.2 1.5 2.2 4.5 0 6M15.5 12.5h4.5", "none", k, 1.1)],
    ["heartGray", "회색 하트", 0, (_k, _bg, mid) =>
      P(HEART, mid)],
    ["gingerbreadMan", "진저브레드 맨", 0, (k, bg) =>
      C(12, 6.5, 3, k)
      + P("M6 11.5h12v2.4h-3.8l2 6.8h-2.6L12 16l-1.6 4.7H7.8l2-6.8H6z", k)
      + C(11, 6, 0.6, bg) + C(13, 6, 0.6, bg) + C(12, 12.6, 0.7, bg) + C(12, 14.5, 0.7, bg)],
    ["babyPacifier", "아기 공갈젖꼭지", 0, (k, bg) =>
      C(12, 15.8, 3.6, "none", k, 1.6)
      + E(12, 11.5, 5.5, 3, bg, k, 1.3)
      + E(12, 7, 2.2, 3, bg, k, 1.2)],
    ["babyRattle", "아기 딸랑이", 0, (k, bg) =>
      C(12, 7.5, 4.4, k) + C(12, 7.5, 1.6, bg)
      + R(10.8, 11.8, 2.4, 5, k)
      + C(12, 19, 2.4, "none", k, 1.4)],
    ["cabins", "통나무집", 0, (k, bg) =>
      R(5.5, 11, 13, 9, bg, k, 1.2)
      + P("M3.5 11.5L12 5l8.5 6.5z", k)
      + R(15.5, 5.5, 2.2, 4, k)
      + R(10.5, 14.5, 3, 5.5, k) + R(7, 13.5, 2.2, 2.4, k) + R(14.8, 13.5, 2.2, 2.4, k)],
    ["houseFunky", "재미있는 집", 0, (k, bg) =>
      P("M5 20L6 10.5l12-1 1 10.5z", bg, k, 1.3)
      + P("M3.5 11.5L11.5 4.5l9 5.5z", k)
      + R(10.5, 14.2, 3, 5.8, k) + C(8.2, 13.5, 1.3, k) + C(15.8, 13.5, 1.3, k)
      + P("M15.5 5.5c.8-1.5 2-1.5 2.5-3", "none", k, 1.1)],
    ["starsBlack", "검은 별", 0, (k) => P(STAR5, k)],
    ["snowflakes", "눈송이", 0, (k) =>
      L(12, 3, 12, 21, k, 1.3) + L(3, 12, 21, 12, k, 1.3) + L(5.6, 5.6, 18.4, 18.4, k, 1.3) + L(18.4, 5.6, 5.6, 18.4, k, 1.3)
      + P("M10 5l2 2 2-2M10 19l2-2 2 2M5 10l2 2-2 2M19 10l-2 2 2 2", "none", k, 1.1)],
    ["snowflakeFancy", "화려한 눈송이", 0, (k, bg) =>
      L(12, 2.5, 12, 21.5, k, 1.1) + L(2.5, 12, 21.5, 12, k, 1.1) + L(5.2, 5.2, 18.8, 18.8, k, 1.1) + L(18.8, 5.2, 5.2, 18.8, k, 1.1)
      + P("M12 6.5l3.5 5.5-3.5 5.5L8.5 12z", bg, k, 1)
      + P("M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5M4.5 9.5L7 12l-2.5 2.5M19.5 9.5L17 12l2.5 2.5", "none", k, 1)
      + C(12, 12, 1.5, k)],
    ["skyrocket", "불꽃 로켓", 0, (k) =>
      P("M4 19.5C5.5 12 10 7.5 18 6.5", "none", k, 1.6)
      + P("M18 6.5l-4-1.8 1.4 3.8z", k)
      + L(17, 3.5, 19, 6, k, 1) + L(20.5, 6.5, 18, 7.5, k, 1) + C(7.5, 14, 1, k) + C(11, 10, 1, k)],
    ["seattle", "우산", 0, (k) =>
      P("M3.5 13A8.5 7.5 0 0 1 20.5 13c-1.8-1-3.5-1-5.5 0-2-1-4-1-6 0-2-1-3.7-1-5.5 0z", k)
      + P("M12 12v6.5c0 1.8-2.4 1.8-2.4.2", "none", k, 1.5) + L(12, 4, 12, 5.8, k, 1.4)],
    ["musicNotes", "음표", 0, (k) =>
      P("M9 16.5V6.5l9-2v10", "none", k, 1.8)
      + L(9, 8.8, 18, 6.8, k, 1.4)
      + E(7, 17, 2.8, 2, k) + E(16, 15, 2.8, 2, k)],
    ["palmsBlack", "검은 야자수", 0, (k) =>
      P("M11.5 21c-.5-4.5 0-8.5 1-11.5", "none", k, 2.4)
      + P("M12.5 9.5C9 7 5.5 7.5 4 10M12.5 9.5C9.5 5.5 6.5 4.8 4.5 6.5M12.5 9.5c2.5-3.5 5.5-4.2 7.5-2.5M12.5 9.5c3.5-2.2 6.5-1.5 7.5 1M12.5 9.5c-2.5 1.2-4.5 2.5-5.5 4.2", "none", k, 1.9)],
    ["mapleLeaf", "단풍잎", 0, (k, bg) =>
      P("M12 3l2 4.5 3.5-1.5-1.5 4 4 1-3 3 1 2.5-5-1V21h-2v-5.5l-5 1 1-2.5-3-3 4-1-1.5-4L10 7.5z", bg, k, 1.2)
      + L(12, 6, 12, 16, k, 0.9) + L(12, 12, 8.5, 10, k, 0.8) + L(12, 12, 15.5, 10, k, 0.8)],
    ["paperClips", "클립", 0, (k) =>
      P("M9 17.5V7.5a3 3 0 0 1 6 0v9.5a4.5 4.5 0 0 1-9 0V8.5a1.5 1.5 0 0 1 3 0v7", "none", k, 1.6)],
    ["shorebirdTracks", "새 발자국", 0, (k) =>
      P("M4 11l4.5 1-4.5 1M6.5 9l2 3-2 3M13 11l4.5 1-4.5 1M15.5 9l2 3-2 3", "none", k, 1.2)],
    ["people", "사람", 0, (k, bg) =>
      C(12, 6.2, 2.4, bg, k, 1.2)
      + P("M5.5 10.5h13v2.4h-4V20h-2v-4.5h-1V20h-2v-7.1h-4z", bg, k, 1.2)],
    ["peopleWaving", "손 흔드는 사람", 0, (k, bg) =>
      C(12, 6.5, 2.3, bg, k, 1.2)
      + P("M6 12.5l3.5-2h5L18.5 6l1.5 1.5-4.5 5.4V20h-2v-4.5h-1V20h-2v-7.1L7 14.5z", bg, k, 1.2)],
    ["eclipsingSquares2", "겹치는 사각형 2", 0, (k, bg) =>
      R(5, 5, 14, 14, bg, k, 1.2) + P("M5 5l14 14H5z", k)],
    ["hypnotic", "최면 원", 0, (k, bg) =>
      C(12, 12, 8.2, k)
      + P("M6.5 12a5.5 5.5 0 0 1 11 0M8.5 12a3.5 3.5 0 0 1 7 0M10.5 12a1.5 1.5 0 0 1 3 0", "none", bg, 1.2)],
    ["diamondsGray", "회색 마름모", 0, (_k, _bg, mid) =>
      P("M12 4l7.5 8-7.5 8-7.5-8z", mid)],
    // 89..123: deco, braiding, knotwork, maze, tribal, pyramids, confetti, mosaic, lightning, gradient
    ["decoArch", "데코 아치", F_BAND, (k, _bg, mid) =>
      R(0, 3, 24, 4, mid) + R(0, 8.5, 24, 7, k) + R(0, 17, 24, 4, mid)],
    ["decoBlocks", "데코 블록", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, bg, k, 1.3) + R(0, 4, 24, 4.5, k) + L(12, 4, 12, 20, k, 1.3)],
    ["circlesLines", "원과 선", F_BAND, (k) =>
      L(0, 6.5, 24, 6.5, k, 1) + L(0, 12, 24, 12, k, 2.2) + L(0, 17.5, 24, 17.5, k, 1)],
    ["papyrus", "파피루스", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M2 12c4-5 16-5 20 0-4 5-16 5-20 0z", bg)
      + C(12, 12, 2.4, k)],
    ["woodwork", "목공", F_BAND, (k) =>
      R(0, 4.5, 24, 2.5, k) + R(0, 9.5, 24, 2, k) + R(0, 13.5, 24, 2, k) + R(0, 17.5, 24, 2.5, k)],
    ["weavingBraid", "땋은 끈", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + L(0, 6.2, 24, 6.2, bg, 1) + L(0, 17.8, 24, 17.8, bg, 1)
      + P("M0 15c4-6 8-6 12 0s8 6 12 0M0 9c4 6 8 6 12 0s8-6 12 0", "none", bg, 1.6)],
    ["weavingRibbon", "리본 엮기", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M0 20L8 4h5L5 20zM12 20L20 4h4l-7 16z", bg)],
    ["weavingAngles", "각진 엮기", F_BAND, (k, bg) =>
      L(0, 12, 24, 12, k, 1)
      + P("M0 12l6-4.5 6 4.5-6 4.5zM12 12l6-4.5 6 4.5-6 4.5z", bg, k, 1.3)],
    ["archedScallops", "아치 조개무늬", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + P("M0 21A12 12 0 0 1 24 21z", bg, k, 1)
      + L(12, 21, 12, 11, k, 0.8) + L(12, 21, 6, 14, k, 0.8) + L(12, 21, 18, 14, k, 0.8)],
    ["safari", "사파리", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M0 12l6-7 6 7-6 7zM12 12l6-7 6 7-6 7z", bg)
      + P("M6 8.5L9.5 12 6 15.5 2.5 12zM18 8.5L21.5 12 18 15.5 14.5 12z", k)],
    ["celticKnotwork", "켈트 매듭", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + L(0, 5.5, 24, 5.5, bg, 1) + L(0, 18.5, 24, 18.5, bg, 1)
      + P("M0 15c4-7 10-7 14 0s6 3 10-3M0 9c4 7 10 7 14 0s6-3 10 3", "none", bg, 1.7)
      + E(12, 12, 7.5, 3.8, "none", bg, 1.2)],
    ["crazyMaze", "미로", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M2 18V6h18v10H6V9h10v4H10", "none", bg, 1.8)],
    ["eclipsingSquares1", "겹치는 사각형 1", F_BAND, (k, bg) =>
      R(1, 4, 22, 16, bg, k, 1.4) + P("M1 4l22 16H1z", k)],
    ["birds", "새 띠", F_BAND, (k, _bg, mid) =>
      R(0, 5, 24, 14, mid)
      + L(0, 5, 24, 5, k, 1.4) + L(0, 19, 24, 19, k, 1.4)
      + C(8, 10, 1.8, k) + P("M6 12c2 0 4 1.5 5 3.5H5z", k) + L(8, 15.5, 8, 18, k, 1)
      + C(18, 10, 1.8, k) + P("M16 12c2 0 4 1.5 5 3.5h-6z", k) + L(18, 15.5, 18, 18, k, 1)],
    ["flowersTeacup", "꽃 찻잔", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + P("M7 12h10l-1.5 6.5h-7z", bg)
      + P("M17 13h2.2c1 0 1 3 0 3H17", "none", bg, 1.2)
      + C(9.5, 9, 2, bg) + C(14.5, 9, 2, bg) + C(12, 7.2, 2, bg)],
    ["northwest", "북서부 무늬", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M2 6h20v12H2z", "none", bg, 1.2)
      + P("M4 8l8 8 8-8", "none", bg, 1.8) + L(12, 8, 12, 16, bg, 1.3)],
    ["southwest", "남서부 무늬", F_BAND | F_COLOR, () =>
      R(0, 5, 24, 14, "#a89999", "#44403c", 0.9)
      + P("M0 17L6 7l6 10 6-10 6 10", "none", "#1f2937", 1.8)
      + P("M4 16l2-3.5L8 16zM16 16l2-3.5L20 16z", "#1f2937")],
    ["tribal6", "부족 무늬 6", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, bg, k, 1.4)
      + P("M2 6h20l-7 6 7 6H2l7-6z", k)
      + R(9, 10.5, 6, 3, bg)],
    ["tribal4", "부족 무늬 4", F_BAND, (k) =>
      L(0, 5.5, 24, 5.5, k, 1.2) + L(0, 18.5, 24, 18.5, k, 1.8)
      + P("M2 8h8l-4 8zM14 8h8l-4 8z", k)],
    ["tribal3", "부족 무늬 3", F_BAND, (k, bg) =>
      R(0, 6, 24, 12, k)
      + P("M2 16l4-8 4 8zM14 8l4 8 4-8z", bg)
      + C(6, 13.5, 1, k) + C(18, 10.5, 1, k)],
    ["tribal2", "부족 무늬 2", F_BAND, (k, bg) =>
      R(0, 6, 24, 12, k)
      + P("M2 17l4-9 4 9h-2.4L6 12.8 4.4 17zM14 17l4-9 4 9h-2.4L18 12.8 16.4 17z", bg)],
    ["tribal5", "부족 무늬 5", F_BAND, (k, bg) =>
      R(0, 4, 12, 16, k) + R(12, 4, 12, 16, bg, k, 1.3)
      + C(6, 12, 2.5, bg) + C(18, 12, 2.5, k)
      + C(6, 12, 1, k) + C(18, 12, 1, bg)],
    ["xIllusions", "X 착시", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, bg, k, 1.1)
      + P("M0 4l12 8-12 8zM24 4L12 12l12 8z", k)
      + L(0, 12, 24, 12, bg, 1.2)],
    ["zanyTriangles", "삼각 띠", F_BAND, (k) =>
      L(0, 5, 24, 5, k, 1) + L(0, 8, 24, 8, k, 1) + L(0, 19, 24, 19, k, 1.2)
      + P("M0 19l6-9 6 9zM12 19l6-9 6 9z", k)],
    ["pyramids", "피라미드", F_BAND, (k, _bg, mid) =>
      P("M0 19L6 5v14zM12 19l6-14v14z", k)
      + P("M6 5l6 14H6zM18 5l6 14h-6z", mid)],
    ["pyramidsAbove", "위에서 본 피라미드", F_BAND, (k, bg, mid) =>
      R(0, 4, 24, 16, mid, k, 0.9)
      + P("M0 4l6 4v8L0 20zM0 20l6-4h12l6 4z", k)
      + R(6, 8, 12, 8, bg, k, 0.8)],
    ["confettiGrays", "회색 색종이", F_BAND, (k, _bg, mid) =>
      R(0, 4, 24, 16, k)
      + P("M2 7l5 1-3 5zM13 6l6 3-4 4zM6 14l5-2 2 6zM18 13l4 2-3 4z", mid)
      + R(9, 8, 3, 2.5, "#d4d4d8") + R(15, 15, 3, 2.5, "#d4d4d8")],
    ["confettiOutline", "윤곽선 색종이", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M3 7l5 2-4 4zM12 6l6 2-3 5zM7 15l5-2 1 5zM17 13l5 1-3 5z", "none", bg, 1)],
    ["confettiWhite", "흰 색종이", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M2 7l6 1-4 6zM13 6l7 2-5 5zM7 14l5-1 1 5zM18 13l4 2-3 4z", bg)],
    ["mosaic", "모자이크", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + R(3, 7, 18, 10, "none", bg, 1.3)
      + R(9.5, 6, 5, 12, bg) + R(6, 9.5, 12, 5, bg)
      + R(10.5, 10.5, 3, 3, k)],
    ["lightning2", "번개 2", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M4 4l3 7H3l4 9M14 4l3 7h-4l4 9M21 4l2 7h-3l2 9", "none", bg, 1.8)],
    ["heebieJeebies", "지그재그 볼트", F_BAND, (k, bg) =>
      R(0, 5, 24, 14, k)
      + P("M1 12l5-4-1 4 6-4-1 4 6-4-1 4 7-4-2 5-6 3 1-3-6 3 1-3-6 3z", bg)],
    ["lightBulb", "전구", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k)
      + C(12, 10.5, 4.2, "none", bg, 1.3)
      + R(10, 15, 4, 3, bg)
      + L(12, 4, 12, 5.5, bg, 1) + L(5.5, 10.5, 7, 10.5, bg, 1) + L(17, 10.5, 18.5, 10.5, bg, 1)],
    ["gradient", "삼각 그러데이션", F_BAND, (k, _bg, mid) =>
      P("M0 19L12 5v14zM12 19L24 5v14z", k)
      + L(3, 16, 12, 16, mid, 1.2) + L(6, 12.5, 12, 12.5, mid, 1.2)
      + L(15, 16, 24, 16, mid, 1.2) + L(18, 12.5, 24, 12.5, mid, 1.2)],
    ["triangleParty", "삼각형 파티", F_BAND, (k, _bg, mid) =>
      P("M2 18l4-8 4 8zM15 6l4 7h-8z", k)
      + P("M8 6l4 7H4zM16 19l4-7 4 7z", mid)
      + P("M10 18l3-5 3 5z", "none", k, 1)],
    // 124..164: moons, ovals, diamonds, chains, teeth, stitches, checkers, basic geometric, certificates, coupons
    ["twistedLines2", "꼬인 선 2", F_BAND, (k) =>
      R(0, 7, 24, 4.5, k) + L(0, 15.5, 24, 15.5, k, 1.4)],
    ["moons", "달", F_BAND, (k, bg) =>
      R(0, 5, 24, 14, k)
      + L(0, 12, 24, 12, bg, 0.8)
      + C(6, 12, 3.8, bg) + C(4.2, 12, 3, k)
      + C(18, 12, 3.8, bg) + C(19.8, 12, 3, k)],
    ["ovals", "타원", F_BAND, (k, bg) =>
      R(0, 6, 24, 12, k) + E(12, 12, 7.2, 3.6, bg)],
    ["doubleDiamonds", "이중 마름모", F_BAND, (k, bg) =>
      R(0, 4, 24, 16, k)
      + P("M12 5.5L19.5 12 12 18.5 4.5 12z", bg)
      + P("M12 8.8L15.5 12 12 15.2 8.5 12z", k)],
    ["chainLink", "사슬", F_BAND, (k, bg) =>
      R(0, 5, 24, 14, k)
      + P("M0 12l6-5.5 6 5.5-6 5.5zM12 12l6-5.5 6 5.5-6 5.5z", bg)
      + P("M3.5 12L6 9.5 8.5 12 6 14.5zM15.5 12L18 9.5 20.5 12 18 14.5z", k)],
    ["triangles", "삼각형", F_BAND, (k) =>
      P("M0 11l6-6 6 6 6-6 6 6zM0 19l6-6 6 6 6-6 6 6z", k)],
    ["tribal1", "부족 무늬 1", F_BAND, (k) =>
      P("M1 6h10l-5 11zM13 6h10l-5 11z", k) + L(0, 19, 24, 19, k, 1.4)],
    ["marqueeToothed", "톱니 전광판", F_BAND, (k) =>
      P("M1 6h10l-5 10z", k) + P("M13 6h10l-5 10z", "none", k, 1.3) + L(0, 18.5, 24, 18.5, k, 1)],
    ["sharksTeeth", "상어 이빨", F_BAND, (k) =>
      P("M2 6h8l-4 11zM14 6h8l-4 11z", "none", k, 1.2)
      + C(6, 18.5, 1.3, k) + C(18, 18.5, 1.3, k)],
    ["sawtooth", "톱니", F_BAND, (k) =>
      L(0, 7, 24, 7, k, 1.3)
      + P("M0 7l6 11 6-11 6 11 6-11", "none", k, 1.4)],
    ["sawtoothGray", "회색 톱니", F_BAND, (_k, _bg, mid) =>
      P("M0 18l6-11 6 11 6-11 6 11z", mid) + L(0, 18.5, 24, 18.5, mid, 1.4)],
    ["postageStamp", "우표", F_BAND, (k) =>
      P("M0 8h2c0 4 5 4 5 0h5c0 4 5 4 5 0h5c0 4 2 4 2 0", "none", k, 1.5)
      + L(0, 17, 24, 17, k, 1.3)],
    ["weavingStrips", "띠 엮기", F_BAND, (k, _bg, mid) =>
      P("M0 16l6-8 6 8 6-8 6 8", "none", k, 3)
      + P("M0 8l6 8 6-8 6 8 6-8", "none", mid, 2.4)],
    ["zigZag", "지그재그", F_BAND, (k, _bg, mid) =>
      P("M0 15l6-7 6 7 6-7 6 7", "none", mid, 5.2)
      + P("M0 15l6-7 6 7 6-7 6 7", "none", k, 2.8)],
    ["crossStitch", "십자수", F_BAND, (k) =>
      P("M2 7l10 10M12 7L2 17M12 7l10 10M22 7L12 17", "none", k, 1.4)],
    ["gems", "보석", F_BAND, (k, bg) =>
      L(0, 12, 24, 12, k, 1.3)
      + R(2, 7.5, 8, 9, bg, k, 1.3) + R(4.5, 10, 3, 4, k)
      + R(14, 7.5, 8, 9, bg, k, 1.3) + R(16.5, 10, 3, 4, k)],
    ["circlesRectangles", "원과 사각형", F_BAND, (k) =>
      L(0, 12, 24, 12, k, 1) + R(2, 9.5, 11, 5, k) + C(19, 12, 2.4, k)],
    ["cornerTriangles", "모서리 삼각형", F_BAND, (_k, _bg, mid) =>
      R(0, 9.5, 24, 5, mid)],
    ["creaturesInsects", "곤충", 0, (k) =>
      E(12, 12, 2.2, 6, k)
      + P("M12 9L5 6M12 9l7-3M12 12H4.5M12 12h7.5M12 15l-6.5 3.5M12 15l6.5 3.5M10.5 6.5L8 3.5M13.5 6.5L16 3.5", "none", k, 1.2)],
    ["zigZagStitch", "지그재그 바느질", F_BAND, (k) =>
      P("M0 15l3-6 3 6 3-6 3 6 3-6 3 6 3-6 3 6", "none", k, 1.3)],
    ["checkered", "체크무늬", F_BAND, (k, bg) =>
      R(0, 5, 24, 14, bg, k, 1.1)
      + R(0, 5, 6, 7, k) + R(12, 5, 6, 7, k) + R(6, 12, 6, 7, k) + R(18, 12, 6, 7, k)],
    ["checkedBarBlack", "검은 체크 막대", F_BAND, (k, bg) =>
      L(0, 5, 24, 5, k, 1.2) + L(0, 19, 24, 19, k, 1.2)
      + R(0, 8, 12, 8, k) + R(12, 8, 12, 8, bg, k, 1.2)],
    ["marquee", "전광판", F_BAND, (k, bg) =>
      R(0, 8.5, 24, 7, bg, k, 1.3) + R(0, 8.5, 12, 7, k)],
    ["basicWhiteDots", "기본 흰 점", F_BAND, (k, bg) =>
      R(0, 3, 24, 18, k) + P("M12 8.2L15.4 12 12 15.8 8.6 12z", bg)],
    ["basicWideMidline", "기본 넓은 중간선", F_BAND, (k) =>
      L(0, 4.5, 24, 4.5, k, 1.4) + R(0, 8, 24, 8, k) + L(0, 19.5, 24, 19.5, k, 1.4)],
    ["basicWideOutline", "기본 넓은 외곽선", F_BAND, (k) =>
      R(0, 3.5, 24, 5, k) + R(0, 15.5, 24, 5, k)],
    ["basicWideInline", "기본 넓은 내곽선", F_BAND, (k) =>
      L(0, 3.5, 24, 3.5, k, 1.3) + R(0, 6.2, 24, 4.4, k) + R(0, 13.4, 24, 4.4, k) + L(0, 20.5, 24, 20.5, k, 1.3)],
    ["basicThinLines", "기본 가는 선", F_BAND, (k) =>
      L(0, 5.5, 24, 5.5, k, 1.2) + L(0, 12, 24, 12, k, 1.2) + L(0, 18.5, 24, 18.5, k, 1.2)],
    ["basicWhiteDashes", "기본 흰 파선", F_BAND, (k, bg) =>
      R(2, 6, 18, 4.2, bg, k, 1.2) + R(2, 13.8, 18, 4.2, bg, k, 1.2)],
    ["basicWhiteSquares", "기본 흰 사각형", F_BAND, (k, bg) =>
      R(3, 5.5, 5.5, 5.5, bg, k, 1.2) + R(15, 5.5, 5.5, 5.5, bg, k, 1.2)
      + R(3, 13.5, 5.5, 5.5, bg, k, 1.2) + R(15, 13.5, 5.5, 5.5, bg, k, 1.2)],
    ["basicBlackSquares", "기본 검은 사각형", F_BAND, (k) =>
      R(3, 5.5, 5.5, 5.5, k) + R(15, 5.5, 5.5, 5.5, k)
      + R(3, 13.5, 5.5, 5.5, k) + R(15, 13.5, 5.5, 5.5, k)],
    ["basicBlackDashes", "기본 검은 파선", F_BAND, (k) =>
      R(2, 6, 18, 4.2, k) + R(2, 13.8, 18, 4.2, k)],
    ["basicBlackDots", "기본 검은 점", F_BAND, (k) =>
      C(6, 8, 2.3, k) + C(18, 8, 2.3, k) + C(6, 16, 2.3, k) + C(18, 16, 2.3, k)],
    ["starsTop", "상단 별", F_BAND, (k) =>
      L(0, 4.5, 24, 4.5, k, 1.2) + L(0, 19.5, 24, 19.5, k, 1.2)
      + '<g transform="translate(0,5.5) scale(0.55)">' + P(STAR5, k) + "</g>"
      + '<g transform="translate(11.5,5.5) scale(0.55)">' + P(STAR5, "none", k, 1.8) + "</g>"],
    ["certificateBanner", "상장 리본", F_BAND, (k, bg) =>
      L(0, 12, 24, 12, k, 1.2)
      + P("M5 9.5h14l-1.5 2.5 1.5 2.5H5L6.5 12z", bg, k, 1.1)],
    ["handmade1", "수제 선 1", F_BAND, (k) =>
      P("M0 12h9.5l2.5-2.5L14.5 12H24", "none", k, 1.3)],
    ["handmade2", "수제 선 2", F_BAND, (k) =>
      P("M0 11.5h8l1.5 1.5h5l1.5-1.5H24", "none", k, 1.3)],
    ["tornPaper", "찢어진 종이", F_BAND, (_k, _bg, mid) =>
      P("M0 13l3-3 3 3 3-2.5 3 2.5 3-3 3 3 3-2.5 3 2.5v3H0z", mid)],
    ["tornPaperBlack", "검은 찢어진 종이", F_BAND, (k) =>
      P("M0 13l3-3 3 3 3-2.5 3 2.5 3-3 3 3 3-2.5 3 2.5v3H0z", k)],
    ["couponCutoutDashes", "쿠폰 절취 파선", F_BAND, (k) =>
      R(2, 10.2, 8.5, 3.6, k) + R(14, 10.2, 8.5, 3.6, k)],
    ["couponCutoutDots", "쿠폰 절취 점선", F_BAND, (k) =>
      C(6, 12, 2.3, k) + C(18, 12, 2.3, k)],
  ];

  const ART_MAP = new Map(ART_CATALOG.map((entry) => [entry[0], entry]));
  const PAGE_BORDER_ARTS = [["none", "(없음)"], ...ART_CATALOG.map(([id, label]) => [id, label])];

  const sanitizeArtColor = (raw) => {
    if (raw === "currentColor") return "currentColor";
    const h = String(raw ?? "").replace(/^#/, "").toUpperCase();
    return /^[0-9A-F]{6}$/.test(h) ? "#" + h : "#000000";
  };

  function isValidPageBorderArt(kind) {
    return typeof kind === "string" && ART_MAP.has(kind);
  }

  function isArtBand(kind) {
    const entry = ART_MAP.get(kind);
    return Boolean(entry && (entry[2] & F_BAND));
  }

  // Pure vector SVG motif in a 24x24 box for each of the 164 ECMA-376 ST_Border art values (PD-1131).
  function artMotifBody(kind, color, forMenu) {
    const entry = ART_MAP.get(kind);
    if (!entry) return "";
    const ink = sanitizeArtColor(color);
    const bg = forMenu ? "var(--color-surface, #ffffff)" : "#ffffff";
    const mid = ink === "currentColor" ? "#9ca3af" : ink === "#000000" ? "#9ca3af" : ink;
    return entry[3](ink, bg, mid);
  }

  function artMotifSvg(kind, color) {
    const body = artMotifBody(kind, color || "#000000", false);
    return body ? '<svg xmlns="' + NS + '" viewBox="0 0 24 24" width="24" height="24">' + body + "</svg>" : "";
  }

  // Dropdown strip: 5 repeating tiles neatly inside x=2..98 so nothing clips against the 136px combo chevron.
  function artIcon(kind, label) {
    if (!kind || kind === "none") return "";
    const entry = ART_MAP.get(kind);
    if (!entry) return "";
    const band = Boolean(entry[2] & F_BAND);
    const motif = artMotifBody(kind, "currentColor", true);
    if (!motif) return "";
    let body = "";
    if (band) {
      for (let i = 0; i < 5; i += 1) {
        body += '<g transform="translate(' + (2 + i * 19).toFixed(1) + ',0.4) scale(0.8)">' + motif + "</g>";
      }
    } else {
      for (let i = 0; i < 5; i += 1) {
        body += '<g transform="translate(' + (3 + i * 19) + ',1.4) scale(0.72)">' + motif + "</g>";
      }
    }
    return svg(125, 20, body, label || "테두리 장식하기");
  }

  // 3x3 SVG frame for CSS `border-image` (`border-image-slice: 30`). Band motifs scale edge-to-edge, rotate
  // 90 degrees on the left/right edges, and use 45-degree mitered clip paths at all four corners so continuous
  // borders form crisp seamless frames.
  function artFrameSvg(kind, color) {
    const entry = ART_MAP.get(kind);
    if (!entry) return "";
    const band = Boolean(entry[2] & F_BAND);
    const motif = artMotifBody(kind, color, false);
    if (!motif) return "";
    if (!band) {
      let body = "";
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          if (row === 1 && col === 1) continue;
          body += '<g transform="translate(' + (col * 30 + 3) + "," + (row * 30 + 3) + ')">' + motif + "</g>";
        }
      }
      return '<svg xmlns="' + NS + '" viewBox="0 0 90 90" width="90" height="90">' + body + "</svg>";
    }
    const defs = "<defs>"
      + '<clipPath id="h0"><polygon points="0,0 30,0 30,30"/></clipPath>'
      + '<clipPath id="v0"><polygon points="0,0 30,30 0,30"/></clipPath>'
      + '<clipPath id="h1"><polygon points="60,0 90,0 60,30"/></clipPath>'
      + '<clipPath id="v1"><polygon points="90,0 90,30 60,30"/></clipPath>'
      + '<clipPath id="h2"><polygon points="0,90 30,90 30,60"/></clipPath>'
      + '<clipPath id="v2"><polygon points="0,60 30,60 0,90"/></clipPath>'
      + '<clipPath id="h3"><polygon points="60,60 90,90 60,90"/></clipPath>'
      + '<clipPath id="v3"><polygon points="60,60 90,60 90,90"/></clipPath>'
      + "</defs>";
    const hCell = (x, y) => '<g transform="translate(' + x + "," + y + ') scale(1.25)">' + motif + "</g>";
    const vCell = (x, y) => '<g transform="translate(' + (x + 30) + "," + y + ') rotate(90) scale(1.25)">' + motif + "</g>";
    const body = defs
      + hCell(30, 0) + hCell(30, 60) + vCell(0, 30) + vCell(60, 30)
      + '<g clip-path="url(#h0)">' + hCell(0, 0) + '</g><g clip-path="url(#v0)">' + vCell(0, 0) + "</g>"
      + '<g clip-path="url(#h1)">' + hCell(60, 0) + '</g><g clip-path="url(#v1)">' + vCell(60, 0) + "</g>"
      + '<g clip-path="url(#h2)">' + hCell(0, 60) + '</g><g clip-path="url(#v2)">' + vCell(0, 60) + "</g>"
      + '<g clip-path="url(#h3)">' + hCell(60, 60) + '</g><g clip-path="url(#v3)">' + vCell(60, 60) + "</g>";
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
    else if (kind === "p5") body = box + '<path d="M6 28L34 4M20 32L64 4M44 32L76 10M60 32L76 20M6 4L34 32M25.5 4L64 32M49.8 4L76 22M65.3 4L76 12" stroke="currentColor" stroke-width="1.2"/>';
    else if (kind === "p6") body = box + '<path d="M6 12h70M6 24h70M18 4v28M30 4v28M42 4v28M54 4v28M66 4v28" stroke="currentColor" stroke-width="1.2"/>';
    else body = box + '<path d="M6 12h70M6 24h70M18 4v28M30 4v28M42 4v28M54 4v28M66 4v28M12 4l-6 8M24 4l-12 16M36 4l-12 16M48 4l-12 16M60 4l-12 16M72 4l-12 16M76 12.7L72 18" stroke="currentColor" stroke-width="1"/>';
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
      // PD-1132: clip each anti-diagonal (x + y = c) strictly to the inner [3, 45] x [3, 45] box.
      for (let c = 6 + step; c < 90; c += step) {
        const x1 = Math.max(3, c - 45), y1 = c - x1;
        const x2 = Math.min(45, c - 3), y2 = c - x2;
        if (x1 < x2) out += '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + ink + '" stroke-width="' + d + '"/>';
      }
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
      for (let y = 8; y <= 40; y += 8) out += '<path d="M3 ' + y + ' q5.25 -4 10.5 0 t10.5 0 t10.5 0 t10.5 0" fill="none" stroke="' + ink + '" stroke-width="1.8"/>';
      return svg(48, 48, rect + out, label || "무늬");
    }
    if (n <= 42) {
      let out = "";
      for (let y = 3; y < 45; y += 9) out += '<line x1="3" y1="' + y + '" x2="45" y2="' + y + '" stroke="' + ink + '" stroke-width="1.4"/><line x1="' + (n % 2 ? 7 : 11) + '" y1="' + y + '" x2="' + (n % 2 ? 7 : 11) + '" y2="' + Math.min(45, y + 9) + '" stroke="' + ink + '" stroke-width="1.4"/>';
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
    isValidPageBorderArt,
    isArtBand,
    artMotifSvg,
    artFrameSvg,
    artBorderImageUrl,
    markup: styleIcon,
    edgeIcon,
    patternIcon,
    fillPatternIcon,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
