(function (host) {
  "use strict";

  // Vector body of a slide shape: the preset geometry with its fill (none when the fill is empty),
  // stroke width and dash pattern. Split from slide-canvas.js, which hands in its helpers.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const DASH_PATTERNS = Object.freeze({ dash: [4, 2], dot: [1, 1.5] });

  function createSlideSvg({ clamp, round2, normalizeHex6 }) {
    function strokeDash(dash, sw) {
      const pattern = DASH_PATTERNS[dash];
      if (!pattern) return "";
      const unit = Math.max(1, sw);
      return pattern.map((n) => round2(n * unit)).join(" ");
    }

    function buildShapeSvg(document, el) {
      const vw = Math.max(24, Math.round(el.w || 200)), vh = Math.max(20, Math.round(el.h || 100));
      const sw = clamp(Number(el.strokeWidthPt ?? 2), 0, 24), pad = Math.max(1, sw / 2);
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "slide-el-shape-svg");
      svg.setAttribute("viewBox", "0 0 " + vw + " " + vh);
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");

      const x0 = pad, y0 = pad, x1 = vw - pad, y1 = vh - pad;
      const w = x1 - x0, h = y1 - y0, cx = vw / 2, cy = vh / 2;
      const fillColor = el.fill ? "#" + normalizeHex6(el.fill, "2563EB") : "none";
      const strokeColor = sw > 0 && el.stroke ? "#" + normalizeHex6(el.stroke, "1D4ED8") : "none";
      const lineShapes = new Set(["line", "lineArrow", "diagonalLine", "diagonalArrow", "doubleArrow", "elbowConnector", "elbowArrow", "curvedArrow", "uTurnArrow", "curvedConnector", "arc", "wave"]);
      const st = el.shapeType || "rect";
      const isLine = lineShapes.has(st);
      svg.setAttribute("stroke", strokeColor);
      svg.setAttribute("stroke-width", String(sw));
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("fill", isLine ? "none" : fillColor);
      const dash = strokeDash(el.dash, sw);
      if (dash) svg.setAttribute("stroke-dasharray", dash);

      const node = (tag, attrs) => {
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        svg.appendChild(n);
        return n;
      };
      const P = (pts) => pts.map(([x, y]) => round2(x) + "," + round2(y)).join(" ");
      const poly = (pts) => node("polygon", { points: P(pts) });
      const path = (d, extra = {}) => node("path", { d, ...extra });
      const line = (ax, ay, bx, by) => path("M" + round2(ax) + " " + round2(ay) + "L" + round2(bx) + " " + round2(by));
      const head = (tipX, tipY, angle, size) => {
        const s = size || Math.max(8, Math.min(18, Math.min(w, h) * 0.22));
        const a = angle, bx = tipX - Math.cos(a) * s, by = tipY - Math.sin(a) * s;
        const nx = -Math.sin(a) * s * 0.5, ny = Math.cos(a) * s * 0.5;
        return node("polygon", {
          points: P([[tipX, tipY], [bx + nx, by + ny], [bx - nx, by - ny]]),
          fill: strokeColor, stroke: "none",
        });
      };
      const regular = (n, rot, inner) => {
        const pts = [];
        const count = inner ? n * 2 : n;
        for (let i = 0; i < count; i += 1) {
          const angle = rot + (i * Math.PI * 2) / count;
          const k = inner && i % 2 === 1 ? inner : 1;
          pts.push([cx + (w / 2) * Math.cos(angle) * k, cy + (h / 2) * Math.sin(angle) * k]);
        }
        return poly(pts);
      };
      // PD-1132: keep all cloud Bezier control points inside [ox, ox + cw] x [oy, oy + ch] so viewBox never clips.
      const cloudPath = (ox, oy, cw, ch) => {
        const r = ch * 0.26;
        const bx = ox + cw * 0.1, by = oy + ch * 0.42;
        return "M" + round2(bx + r * 0.4) + " " + round2(by + ch * 0.12)
          + "C" + round2(ox + cw * 0.01) + " " + round2(oy + ch * 0.36) + " " + round2(ox + cw * 0.12) + " " + round2(oy + ch * 0.08) + " " + round2(ox + cw * 0.29) + " " + round2(oy + ch * 0.19)
          + "C" + round2(ox + cw * 0.35) + " " + round2(oy) + " " + round2(ox + cw * 0.57) + " " + round2(oy) + " " + round2(ox + cw * 0.62) + " " + round2(oy + ch * 0.21)
          + "C" + round2(ox + cw * 0.84) + " " + round2(oy + ch * 0.1) + " " + round2(ox + cw) + " " + round2(oy + ch * 0.4) + " " + round2(ox + cw * 0.88) + " " + round2(oy + ch * 0.56)
          + "C" + round2(ox + cw * 0.96) + " " + round2(oy + ch * 0.81) + " " + round2(ox + cw * 0.69) + " " + round2(oy + ch * 0.96) + " " + round2(ox + cw * 0.54) + " " + round2(oy + ch * 0.83)
          + "C" + round2(ox + cw * 0.4) + " " + round2(oy + ch) + " " + round2(ox + cw * 0.17) + " " + round2(oy + ch * 0.95) + " " + round2(ox + cw * 0.15) + " " + round2(oy + ch * 0.81)
          + "C" + round2(ox + cw * 0.04) + " " + round2(oy + ch * 0.77) + " " + round2(ox) + " " + round2(oy + ch * 0.56) + " " + round2(bx + r * 0.4) + " " + round2(by + ch * 0.12) + "Z";
      };

      if (st === "ellipse") {
        node("ellipse", { cx: round2(cx), cy: round2(cy), rx: round2(Math.max(2, w / 2)), ry: round2(Math.max(2, h / 2)) });
      } else if (st === "triangle") {
        poly([[cx, y0], [x1, y1], [x0, y1]]);
      } else if (st === "rect" || st === "roundRect") {
        const attrs = { x: round2(x0), y: round2(y0), width: round2(Math.max(2, w)), height: round2(Math.max(2, h)) };
        if (st === "roundRect") {
          const r = round2(Math.min(18, Math.min(w, h) * 0.2));
          attrs.rx = r; attrs.ry = r;
        }
        node("rect", attrs);
      } else if (st === "diamond") {
        poly([[cx, y0], [x1, cy], [cx, y1], [x0, cy]]);
      } else if (st === "rightArrow") {
        const headX = x0 + w * 0.66, yTop = y0 + h * 0.26, yBot = y0 + h * 0.74;
        poly([[x0, yTop], [headX, yTop], [headX, y0], [x1, cy], [headX, y0 + h], [headX, yBot], [x0, yBot]]);
      } else if (st === "leftArrow") {
        const headX = x0 + w * 0.34, yTop = y0 + h * 0.26, yBot = y0 + h * 0.74;
        poly([[x1, yTop], [headX, yTop], [headX, y0], [x0, cy], [headX, y0 + h], [headX, yBot], [x1, yBot]]);
      } else if (st === "callout") {
        const bodyBot = y0 + h * 0.78;
        poly([[x0, y0], [x1, y0], [x1, bodyBot], [x0 + w * 0.36, bodyBot], [x0 + w * 0.16, y1], [x0 + w * 0.22, bodyBot], [x0, bodyBot]]);
      } else if (st === "roundCallout") {
        const bodyBot = y0 + h * 0.78, r = Math.min(16, Math.min(w, h) * 0.18);
        const d = "M" + round2(x0 + r) + " " + round2(y0) + "L" + round2(x1 - r) + " " + round2(y0) + "Q" + round2(x1) + " " + round2(y0) + " " + round2(x1) + " " + round2(y0 + r)
          + "L" + round2(x1) + " " + round2(bodyBot - r) + "Q" + round2(x1) + " " + round2(bodyBot) + " " + round2(x1 - r) + " " + round2(bodyBot)
          + "L" + round2(x0 + w * 0.38) + " " + round2(bodyBot) + "L" + round2(x0 + w * 0.18) + " " + round2(y1) + "L" + round2(x0 + w * 0.24) + " " + round2(bodyBot)
          + "L" + round2(x0 + r) + " " + round2(bodyBot) + "Q" + round2(x0) + " " + round2(bodyBot) + " " + round2(x0) + " " + round2(bodyBot - r)
          + "L" + round2(x0) + " " + round2(y0 + r) + "Q" + round2(x0) + " " + round2(y0) + " " + round2(x0 + r) + " " + round2(y0) + "Z";
        path(d);
      } else if (st === "cloudCallout") {
        path(cloudPath(x0 + w * 0.14, y0, w * 0.86, h * 0.86));
        poly([[x0 + w * 0.2, y0 + h * 0.7], [x0 + w * 0.06, y1], [x0 + w * 0.36, y0 + h * 0.78]]);
      } else if (st === "cloud") {
        path(cloudPath(x0, y0, w, h));
      } else if (st === "parallelogram") {
        const s = w * 0.2;
        poly([[x0 + s, y0], [x1, y0], [x1 - s, y1], [x0, y1]]);
      } else if (st === "trapezoid") {
        const s = w * 0.2;
        poly([[x0 + s, y0], [x1 - s, y0], [x1, y1], [x0, y1]]);
      } else if (st === "pentagon") regular(5, -Math.PI / 2);
      else if (st === "hexagon") regular(6, 0);
      else if (st === "heptagon") regular(7, -Math.PI / 2);
      else if (st === "octagon") regular(8, Math.PI / 8);
      else if (st === "star4") regular(4, -Math.PI / 2, 0.38);
      else if (st === "star5") regular(5, -Math.PI / 2, 0.42);
      else if (st === "star6") regular(6, -Math.PI / 2, 0.5);
      else if (st === "star8") regular(8, -Math.PI / 2, 0.62);
      else if (st === "cross" || st === "plus") {
        const t = st === "cross" ? 0.32 : 0.18;
        const ax = w * (0.5 - t / 2), ay = h * (0.5 - t / 2);
        poly([[cx - ax, y0], [cx + ax, y0], [cx + ax, cy - ay], [x1, cy - ay], [x1, cy + ay], [cx + ax, cy + ay], [cx + ax, y1], [cx - ax, y1], [cx - ax, cy + ay], [x0, cy + ay], [x0, cy - ay], [cx - ax, cy - ay]]);
      } else if (st === "chevron") {
        poly([[x0, y0], [x0 + w * 0.36, y0], [x1, cy], [x0 + w * 0.36, y1], [x0, y1], [x0 + w * 0.34, cy]]);
      } else if (st === "plaque") {
        const s = w * 0.12;
        poly([[x0 + s, y0], [x1 - s, y0], [x1, cy], [x1 - s, y1], [x0 + s, y1], [x0, cy]]);
      } else if (st === "line") {
        line(x0, y1, x1, y0);
      } else if (st === "lineArrow" || st === "diagonalArrow") {
        const ex = x1, ey = st === "lineArrow" ? cy : y0;
        const sx = x0, sy = st === "lineArrow" ? cy : y1;
        line(sx, sy, ex, ey);
        head(ex, ey, Math.atan2(ey - sy, ex - sx));
      } else if (st === "diagonalLine") {
        line(x0, y1, x1, y0);
      } else if (st === "doubleArrow") {
        line(x0, cy, x1, cy);
        head(x1, cy, 0);
        head(x0, cy, Math.PI);
      } else if (st === "elbowConnector") {
        path("M" + round2(x0) + " " + round2(cy) + "L" + round2(cx) + " " + round2(cy) + "L" + round2(cx) + " " + round2(y0) + "L" + round2(x1) + " " + round2(y0));
      } else if (st === "elbowArrow") {
        path("M" + round2(x0) + " " + round2(cy) + "L" + round2(cx) + " " + round2(cy) + "L" + round2(cx) + " " + round2(y0) + "L" + round2(x1 - 6) + " " + round2(y0));
        head(x1, y0, 0);
      } else if (st === "curvedArrow") {
        path("M" + round2(x0) + " " + round2(y0 + h * 0.7) + "Q" + round2(cx) + " " + round2(y0 - h * 0.2) + " " + round2(x1 - 6) + " " + round2(y0 + h * 0.4));
        head(x1, y0 + h * 0.4, Math.atan2(h * 0.6, w));
      } else if (st === "curvedConnector") {
        path("M" + round2(x0) + " " + round2(y0 + h * 0.7) + "Q" + round2(cx) + " " + round2(y0 - h * 0.2) + " " + round2(x1) + " " + round2(y0 + h * 0.4));
      } else if (st === "arc") {
        path("M" + round2(x0) + " " + round2(y1) + "Q" + round2(cx) + " " + round2(y0 - h * 0.4) + " " + round2(x1) + " " + round2(y1));
      } else if (st === "wave") {
        const yc = cy, amp = h * 0.28, half = w / 2;
        path("M" + round2(x0) + " " + round2(yc) + "C" + round2(x0 + half * 0.25) + " " + round2(yc - amp) + " " + round2(x0 + half * 0.25) + " " + round2(yc + amp) + " " + round2(x0 + half) + " " + round2(yc)
          + "C" + round2(x0 + half * 1.25) + " " + round2(yc - amp) + " " + round2(x0 + half * 1.75) + " " + round2(yc + amp) + " " + round2(x1) + " " + round2(yc));
      } else if (st === "uTurnArrow") {
        const r = Math.min(w, h) * 0.22;
        path("M" + round2(x0 + r) + " " + round2(y1) + "L" + round2(x0 + r) + " " + round2(y0 + r) + "Q" + round2(x0 + r) + " " + round2(y0) + " " + round2(x0 + r * 2) + " " + round2(y0) + "L" + round2(x1 - 10) + " " + round2(y0));
        head(x1, y0, 0);
      } else {
        node("rect", { x: round2(x0), y: round2(y0), width: round2(Math.max(2, w)), height: round2(Math.max(2, h)) });
      }
      return svg;
    }

    return { buildShapeSvg };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_SVG__ = createSlideSvg;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
