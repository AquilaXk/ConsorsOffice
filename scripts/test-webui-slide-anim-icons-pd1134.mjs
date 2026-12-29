import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// PD-1134 regression guards for SLIDE animation gallery icons matched 1:1 to reference-app captures:
// - anim-fx-checkerboard: 5-pointed star with mathematically star-clipped checkerboard cells
// - anim-fx-wedge: 5-pointed star with 72-degree top unfilled V-wedge and lower 4-point fill
// - Two-tone green palette (#D8F0E3 / #107C41 / #2B303A / #FFFFFF, 1.6px) and WCAG light/dark contrast

const ROOT = new URL("../", import.meta.url);
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, ROOT)), "utf8");

function relLum(hex) {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const [hi, lo] = [relLum(hexA), relLum(hexB)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const makeEl = (tag) => ({
  tag,
  attrs: {},
  children: [],
  setAttribute(k, v) { this.attrs[k] = String(v); },
  getAttribute(k) { return this.attrs[k] ?? null; },
  appendChild(c) { this.children.push(c); return c; },
});
const fakeDoc = {
  createElementNS: (_ns, tag) => makeEl(tag),
  createElement: (tag) => makeEl(tag),
};

function loadIconsApi() {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(read("crates/consorsoffice-app/ui/icons.js"))();
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  return host.__CONSORSOFFICE_ICONS__;
}

function assertCoordsInBounds(d, label, minX, maxX, minY, maxY) {
  const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.ok(nums.length >= 4 && nums.length % 2 === 0, `${label} has x/y pairs`);
  for (let i = 0; i < nums.length; i += 2) {
    const x = nums[i];
    const y = nums[i + 1];
    assert.ok(x >= minX && x <= maxX, `${label} x=${x} outside [${minX}..${maxX}]`);
    assert.ok(y >= minY && y <= maxY, `${label} y=${y} outside [${minY}..${maxY}]`);
  }
}

test("PD-1134: anim-fx-checkerboard uses 5-pointed star silhouette with clipped checkerboard cells", () => {
  const api = loadIconsApi();
  const svg = api.createIcon(fakeDoc, "anim-fx-checkerboard");
  assert.equal(svg.attrs.viewBox, "0 0 24 24");
  assert.equal(svg.attrs["aria-hidden"], "true");
  assert.equal(svg.attrs.focusable, "false");
  assert.equal(svg.children.length, 3, "base star fill + clipped checker cells + outer star stroke");

  const [base, cells, outline] = svg.children;
  assert.equal(base.attrs.fill, "#D8F0E3");
  assert.equal(base.attrs.stroke, "none");
  assert.ok(base.attrs.d.startsWith("M12 3.8L14.2 9.3L20.2 9.7"), "5-pointed star base path");
  assert.ok(!base.attrs.d.includes("A1 1"), "no legacy square frame arc");

  assert.equal(cells.attrs.fill, "#107C41");
  assert.equal(cells.attrs.stroke, "none");
  const subpaths = cells.attrs.d.split("Z").filter((s) => s.trim().length > 0);
  assert.ok(subpaths.length >= 8, `expected >= 8 clipped checkerboard subpaths, got ${subpaths.length}`);
  assertCoordsInBounds(cells.attrs.d, "anim-fx-checkerboard cells", 3.8, 20.2, 3.8, 19.4);

  assert.equal(outline.attrs.fill, "none");
  assert.equal(outline.attrs.stroke, "#107C41");
  assert.equal(outline.attrs["stroke-width"], "1.6");
  assert.equal(outline.attrs["stroke-linecap"], "round");
  assert.equal(outline.attrs["stroke-linejoin"], "round");
  assert.equal(outline.attrs.d, base.attrs.d, "outline matches star base silhouette");
  assertCoordsInBounds(outline.attrs.d, "anim-fx-checkerboard outline", 3.8, 20.2, 3.8, 19.4);
});

test("PD-1134: anim-fx-wedge uses 5-pointed star silhouette with 72-degree top unfilled V-wedge", () => {
  const api = loadIconsApi();
  const svg = api.createIcon(fakeDoc, "anim-fx-wedge");
  assert.equal(svg.attrs.viewBox, "0 0 24 24");
  assert.equal(svg.attrs["aria-hidden"], "true");
  assert.equal(svg.attrs.focusable, "false");
  assert.equal(svg.children.length, 4, "top white V-wedge + lower 4-point fill + V-wedge rays + outer star stroke");

  const [topWedge, lowerStar, rays, outline] = svg.children;
  assert.equal(topWedge.attrs.fill, "#FFFFFF");
  assert.equal(topWedge.attrs.stroke, "none");
  assert.equal(topWedge.attrs.d, "M12 3.8L14.2 9.3L12 12.4L9.8 9.3Z");

  assert.equal(lowerStar.attrs.fill, "#D8F0E3");
  assert.equal(lowerStar.attrs.stroke, "none");
  assert.ok(lowerStar.attrs.d.startsWith("M12 12.4L14.2 9.3L20.2 9.7"), "lower 4-point star body");
  assert.ok(!lowerStar.attrs.d.includes("A8 8"), "no legacy circular pie arc");

  assert.equal(rays.attrs.fill, "none");
  assert.equal(rays.attrs.stroke, "#2B303A");
  assert.equal(rays.attrs["stroke-width"], "1.6");
  assert.equal(rays.attrs["stroke-linecap"], "round");
  assert.equal(rays.attrs["stroke-linejoin"], "round");
  assert.equal(rays.attrs.d, "M9.8 9.3L12 12.4L14.2 9.3");

  assert.equal(outline.attrs.fill, "none");
  assert.equal(outline.attrs.stroke, "#107C41");
  assert.equal(outline.attrs["stroke-width"], "1.6");
  assert.equal(outline.attrs["stroke-linecap"], "round");
  assert.equal(outline.attrs["stroke-linejoin"], "round");
  assert.ok(outline.attrs.d.startsWith("M12 3.8L14.2 9.3L20.2 9.7"), "outer 5-pointed star outline");
  for (const [idx, child] of svg.children.entries()) {
    assertCoordsInBounds(child.attrs.d, `anim-fx-wedge layer ${idx}`, 3.8, 20.2, 3.8, 19.4);
  }
});

test("PD-1134: light/dark palette contrasts and all 18 SLIDE gallery animation icons resolve cleanly", () => {
  const tokensCss = read("crates/consorsoffice-app/ui/tokens.css");
  const shellCss = read("crates/consorsoffice-app/ui/shell.css");
  const darkBlock = tokensCss.slice(tokensCss.indexOf(':root[data-theme-effective="dark"]'));
  const tokenMap = Object.fromEntries(
    [...darkBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]])
  );

  // Checkerboard alternating cell contrast (light 4.39:1 >= WCAG 1.4.11 3.0:1, dark 6.65:1 >= WCAG AA 4.5:1)
  const crLight = contrastRatio("#107C41", "#D8F0E3");
  const crDark = contrastRatio(tokenMap["--icon-dark-green"], tokenMap["--icon-dark-green-fill"]);
  assert.ok(crLight >= 4.0, `checkerboard light cell contrast ${crLight.toFixed(2)} < 4.0`);
  assert.ok(crDark >= 6.0, `checkerboard dark cell contrast ${crDark.toFixed(2)} < 6.0`);

  // Wedge V-ray contrast against both fills in dark mode
  for (const fillTok of ["--icon-dark-white", "--icon-dark-green-fill"]) {
    const cr = contrastRatio(tokenMap["--ui-text"], tokenMap[fillTok]);
    assert.ok(cr >= 8.0, `wedge dark V-ray vs ${fillTok} contrast ${cr.toFixed(2)} < 8.0`);
  }

  for (const suffix of ["D8F0E3", "107C41", "FFFFFF"]) {
    assert.ok(shellCss.includes(`[fill$="${suffix}"]`), `shell.css dark fill remap for ${suffix}`);
  }
  for (const suffix of ["107C41", "2B303A"]) {
    assert.ok(shellCss.includes(`[stroke$="${suffix}"]`), `shell.css dark stroke remap for ${suffix}`);
  }

  // All 18 SLIDE gallery icons declared in ribbon-home-extras.js resolve in icons.js
  const extrasSrc = read("crates/consorsoffice-app/ui/ribbon-home-extras.js");
  const iconNames = [...extrasSrc.matchAll(/"(anim-fx-[a-z-]+)"/g)].map((m) => m[1]);
  assert.equal(iconNames.length, 18, "18 SLIDE animation gallery icons");
  const api = loadIconsApi();
  for (const name of iconNames) {
    assert.ok(api.hasIcon(name), `missing icon ${name}`);
    const svg = api.createIcon(fakeDoc, name);
    assert.equal(svg.attrs.viewBox, "0 0 24 24");
    assert.ok(svg.children.length > 0, `${name} renders paths`);
  }
});
