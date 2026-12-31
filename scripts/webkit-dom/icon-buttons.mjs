import assert from "node:assert/strict";

// Icon buttons keep one SVG centered in the button box: the status bar zoom -/+ buttons and every single-icon
// button of the screen are measured in the engine, not read from CSS (the status bar -/+ once drew a 24px source
// magnifier shifted 3px over a 20px button whose pseudo-element extended the hit area).
export async function assertIconButtonAlignment(page, { requireZoom = true } = {}) {
  const rows = await page.evaluate(() => {
    const vis = (el) => {
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), cx: +(r.x + r.width / 2).toFixed(2), cy: +(r.y + r.height / 2).toFixed(2) };
    };
    const textOutsideIcons = (el) => {
      let out = "";
      for (const node of el.childNodes) {
        if (node.nodeType === 3) out += node.textContent;
        else if (node.nodeType === 1) {
          const tag = node.tagName.toLowerCase();
          if (tag === "svg" || node.getAttribute("aria-hidden") === "true") continue;
          out += textOutsideIcons(node);
        }
      }
      return out.replace(/\s+/g, " ").trim();
    };
    const ownHit = (el, x, y) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === el || el.contains(hit));
    };
    const hitExtent = (el, br, dx, dy) => {
      const limit = Math.max(br.w, br.h) / 2 + 8;
      let d = 0;
      while (d + 0.25 <= limit && ownHit(el, br.cx + dx * (d + 0.25), br.cy + dy * (d + 0.25))) d += 0.25;
      return +(d * 2).toFixed(2);
    };
    const out = [];
    for (const el of document.querySelectorAll('button, [role="button"], a[href]')) {
      if (!vis(el)) continue;
      const svgs = [...el.querySelectorAll("svg")].filter(vis);
      const id = el.id || "";
      const zoomStep = id === "btn-zoom-out" || id === "btn-zoom-in";
      if (!zoomStep) {
        if (svgs.length !== 1 || textOutsideIcons(el) !== "" || el.querySelector(".eo-ribbon-caret, .eo-chevron")) continue;
      }
      const br = rect(el);
      const svg = svgs[0] ? rect(svgs[0]) : null;
      const cs = getComputedStyle(el);
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const bri = parseFloat(cs.borderRightWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      const contentCx = br.x + br.w / 2 + (bl - bri) / 2;
      const contentCy = br.y + br.h / 2 + (bt - bb) / 2;
      const row = {
        id, cls: String(el.className?.baseVal ?? el.className ?? ""), zoomStep, button: br, svg,
        deviation: svg ? { dx: +(svg.cx - contentCx).toFixed(2), dy: +(svg.cy - contentCy).toFixed(2) } : null,
        inside: !!svg && svg.x >= br.x - 0.5 && svg.y >= br.y - 0.5 && svg.x + svg.w <= br.x + br.w + 0.5 && svg.y + svg.h <= br.y + br.h + 0.5,
        color: cs.color,
        glyphToken: cs.getPropertyValue("--zoom-slider-glyph").trim(),
      };
      if (svg && zoomStep) {
        row.hit = {
          w: +(hitExtent(el, br, -1, 0) / 2 + hitExtent(el, br, 1, 0) / 2).toFixed(2),
          h: +(hitExtent(el, br, 0, -1) / 2 + hitExtent(el, br, 0, 1) / 2).toFixed(2),
        };
        const path = svgs[0].querySelector("path");
        const ps = path ? getComputedStyle(path) : null;
        const ss = getComputedStyle(svgs[0]);
        row.paint = { fill: ps?.fill ?? "", stroke: ps?.stroke ?? "", svgStroke: ss.stroke };
        row.after = getComputedStyle(el, "::after").content;
      }
      out.push(row);
    }
    return out;
  });
  const alignment = rows.filter((r) => r.deviation && (Math.abs(r.deviation.dx) > 1 || Math.abs(r.deviation.dy) > 1 || !r.inside));
  assert.deepEqual(alignment.map((r) => ({ id: r.id, cls: r.cls, deviation: r.deviation, inside: r.inside })), [], "single-icon buttons keep the SVG centered inside the button box");
  if (requireZoom) {
    for (const id of ["btn-zoom-out", "btn-zoom-in"]) {
      const row = rows.find((r) => r.id === id);
      assert.ok(row && row.svg, `${id} has one visible SVG`);
      assert.equal(row.zoomStep, true);
      assert.ok(Math.abs(row.deviation.dx) <= 0.5 && Math.abs(row.deviation.dy) <= 0.5, `${id} SVG center deviation ${JSON.stringify(row.deviation)} stays within 0.5px`);
      assert.ok(row.inside, `${id} SVG stays inside the button box (${JSON.stringify(row.svg)} in ${JSON.stringify(row.button)})`);
      assert.ok(Math.abs(row.svg.w - row.button.w) <= 0.5 && Math.abs(row.svg.h - row.button.h) <= 0.5, `${id} SVG box ${row.svg.w}x${row.svg.h} matches the ${row.button.w}x${row.button.h} button`);
      assert.ok(Math.abs(row.hit.w - row.button.w) <= 1 && Math.abs(row.hit.h - row.button.h) <= 1, `${id} hit area ${row.hit.w}x${row.hit.h} matches the ${row.button.w}x${row.button.h} visual box`);
      assert.equal(row.after, "none", `${id} has no pseudo-element extending its pointer area`);
      assert.ok(row.paint.fill === "none" && row.paint.stroke === row.color, `${id} draws the token-colored stroke glyph (fill ${row.paint.fill}, stroke ${row.paint.stroke}, button color ${row.color})`);
      assert.ok(row.glyphToken !== "", `${id} resolves --zoom-slider-glyph`);
    }
  }
  return rows;
}

export function iconButtonGuardStep(module, { requireZoom = true } = {}) {
  return [
    "status bar zoom -/+ and single-icon buttons keep their SVG centered in the button box and the click area equal to the visual box",
    async (page) => {
      const rows = await assertIconButtonAlignment(page, { requireZoom });
      const zoomed = requireZoom ? rows.length - 2 : rows.length;
      console.log(`     engine: ${module} icon buttons centered=${zoomed}${requireZoom ? ", zoom -/+ boxes 20x20 with 8px linear glyphs" : ""}`);
    },
  ];
}
