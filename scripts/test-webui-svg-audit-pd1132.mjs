import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// PD-1132 regression guards for the full-repo SVG visual & structural audit:
// - Dark-mode two-tone icon pastel/accent token remaps and WCAG contrast
// - 5 SLIDE animation gallery icons aligned with the two-tone green set
// - 25 HWP toolbar dark-mode overrides, 18px .md-icon box, and .icon-new-doc
// - HWP border dialogs double-line preview (type === 8) and aria-hidden
// - border-styles.js / slide-svg.js geometry bounds and board-studio.js pie fallback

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

test("PD-1132: dark-mode two-tone SVG icon tokens and shell.css remaps prevent washout and keep WCAG contrast", () => {
  const tokensCss = read("crates/consorsoffice-app/ui/tokens.css");
  const shellCss = read("crates/consorsoffice-app/ui/shell.css");

  const darkBlock = tokensCss.slice(tokensCss.indexOf(':root[data-theme-effective="dark"]'));
  const tokenMap = Object.fromEntries(
    [...darkBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]])
  );

  const ink = tokenMap["--ui-text"];
  const bgToolbar = tokenMap["--ui-bg-light"];
  const bgSurface = tokenMap["--ui-surface"];
  assert.ok(ink && bgToolbar && bgSurface, "dark theme base tokens exist");

  const fillTokens = [
    "--icon-dark-white", "--icon-dark-neutral", "--icon-dark-blue-fill", "--icon-dark-green-fill",
    "--icon-dark-orange-fill", "--icon-dark-amber-fill", "--icon-dark-red-fill",
    "--icon-dark-purple-fill", "--icon-dark-cyan-fill",
  ];
  for (const name of fillTokens) {
    assert.ok(tokenMap[name], `missing token ${name}`);
    const cr = contrastRatio(ink, tokenMap[name]);
    assert.ok(cr >= 7.0, `${name} (${tokenMap[name]}) vs ${ink} CR=${cr.toFixed(2)} < 7.0`);
  }

  const accentTokens = [
    "--icon-dark-blue", "--icon-dark-green", "--icon-dark-orange", "--icon-dark-amber",
    "--icon-dark-red", "--icon-dark-purple", "--icon-dark-cyan",
  ];
  for (const name of accentTokens) {
    assert.ok(tokenMap[name], `missing token ${name}`);
    for (const [surfName, surfHex] of [["toolbar", bgToolbar], ["surface", bgSurface]]) {
      const cr = contrastRatio(tokenMap[name], surfHex);
      assert.ok(cr >= 4.5, `${name} (${tokenMap[name]}) on ${surfName} (${surfHex}) CR=${cr.toFixed(2)} < 4.5`);
    }
  }

  for (const suffix of ["FFFFFF", "F1F5F9", "DCE8FA", "D8F0E3", "FCE2DB", "FEF0C7", "FADCE0", "EDE9FE", "D8F1F6", "6B7280"]) {
    assert.ok(
      shellCss.includes(`:root[data-theme-effective="dark"] .eo-icon [fill$="${suffix}"]`),
      `shell.css dark fill remap missing for ${suffix}`
    );
  }
  for (const suffix of ["185ABD", "107C41", "C43E1C", "C27803", "C82333", "6D28D9", "0E7490"]) {
    assert.ok(
      shellCss.includes(`:root[data-theme-effective="dark"] .eo-icon [stroke$="${suffix}"]`),
      `shell.css dark stroke remap missing for ${suffix}`
    );
    assert.ok(
      shellCss.includes(`:root[data-theme-effective="dark"] .eo-icon [fill$="${suffix}"]`),
      `shell.css dark fill remap missing for ${suffix}`
    );
  }
  assert.ok(
    !shellCss.includes('[stroke$="FFFFFF"]'),
    "artspace-glass white highlight stroke must remain unremapped"
  );
});

test("PD-1132: all icons.js drawings have valid non-empty geometry and 5 anim-fx icons match the two-tone green set", () => {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(read("crates/consorsoffice-app/ui/icons.js"))();
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  const api = host.__CONSORSOFFICE_ICONS__;
  const keys = Object.keys(api.ICONS);
  assert.ok(keys.length >= 519, `expected >= 519 icons, got ${keys.length}`);

  for (const k of keys) {
    const svg = api.createIcon(fakeDoc, k);
    assert.equal(svg.attrs.viewBox, "0 0 24 24", `${k} viewBox`);
    assert.ok(svg.children.length > 0, `${k} has at least one child`);
    for (const child of svg.children) {
      if (child.tag === "path") {
        assert.ok(child.attrs.d && child.attrs.d.trim().length > 0, `${k} non-empty path d`);
      }
    }
  }

  for (const k of ["anim-fx-checkerboard", "anim-fx-random-bar", "anim-fx-wedge", "anim-fx-bounce", "anim-fx-grow-and-turn"]) {
    const svg = api.createIcon(fakeDoc, k);
    const colors = svg.children.flatMap((c) => [c.attrs.fill, c.attrs.stroke]).filter(Boolean);
    assert.ok(!colors.includes("#535a39") && !colors.includes("#c7ccb2"), `${k} no legacy olive disc`);
    assert.ok(colors.includes("#D8F0E3") && colors.includes("#107C41"), `${k} uses two-tone green palette`);
  }
});

test("PD-1132: HWP toolbar has 25 dark overrides and menu icons avoid clipping and empty new-doc cell", () => {
  const css = read("apps/hwp-studio/src/eo-overrides.css");
  assert.equal((css.match(/data:image\/svg\+xml;base64,/g) || []).length, 25, "25 light base64 toolbar icons preserved");

  const darkRules = [...css.matchAll(/^:root\[data-theme-effective="dark"\]\s+(?:\.tb-sprite\.|#tb-|\.tb-btn\[data-cmd=)[^\n]+$/gm)];
  assert.equal(darkRules.length, 25, "all 25 HWP toolbar icons have dark-mode overrides");
  for (const [rule] of darkRules) {
    assert.ok(rule.includes("data:image/svg+xml,"), `dark rule uses URL-encoded SVG: ${rule.slice(0, 60)}`);
    assert.ok(!rule.includes("2B303A"), `dark rule must not keep dark #2B303A stroke: ${rule.slice(0, 60)}`);
  }
  assert.match(css, /:root\[data-theme-effective="dark"\] \.tb-sprite\.icon-ctrl-mark \{[^}]*!important;/);
  assert.match(css, /:root\[data-theme-effective="dark"\] \.tb-sprite\.icon-para-mark \{[^}]*!important;/);
  assert.match(css, /\.md-icon\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/);
  assert.match(css, /\.md-icon\.icon-new-doc\s*\{[^}]*background-image:\s*url\("data:image\/svg\+xml,/);
  assert.match(css, /:root\[data-theme-effective="dark"\] \.md-icon\.icon-new-doc\s*\{[^}]*background-image:\s*url\("data:image\/svg\+xml,/);
});

test("PD-1132: HWP border dialogs preview double line as type 8 and mark decorative SVGs aria-hidden", () => {
  for (const rel of [
    "apps/hwp-studio/src/upstream/ui/cell-border-bg-dialog.ts",
    "apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts",
  ]) {
    const src = read(rel);
    assert.ok(!src.includes("if (b.type === 7)"), `${rel} must use type === 8 for HWP double line`);
    assert.ok(src.includes("if (b.type === 8)"), `${rel} checks type === 8 for double-line preview`);
  }
  const tcp = read("apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts");
  assert.ok(tcp.includes("btn.setAttribute('aria-label', pos.label)"), "caption position buttons have aria-label");
  for (const rel of [
    "apps/hwp-studio/src/upstream/ui/page-border-dialog.ts",
    "apps/hwp-studio/src/upstream/engine/input-handler.ts",
    "apps/hwp-studio/src/upstream/engine/input-handler-connector.ts",
    "apps/hwp-studio/src/upstream/engine/table-object-renderer.ts",
    "crates/consorsoffice-app/ui/sheet-shape-ui.js",
    "crates/consorsoffice-app/ui/slide-anim-path.js",
  ]) {
    const src = read(rel);
    assert.match(src, /setAttribute\(['"]aria-hidden['"],\s*['"]true['"]\)/, `${rel} marks decorative SVG aria-hidden`);
  }
});

test("PD-1132: border-styles.js patterns stay strictly inside their frame boxes", () => {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(read("crates/consorsoffice-app/ui/border-styles.js"))();
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  const bs = host.__CONSORSOFFICE_BORDER_STYLES__;

  for (const [k, label] of bs.HWP_PATTERNS) {
    const markup = bs.patternIcon(k, label);
    for (const m of markup.matchAll(/\bM(-?[\d.]+)\s+(-?[\d.]+)/g)) {
      const x = Number(m[1]), y = Number(m[2]);
      assert.ok(x >= 6 && x <= 76 && y >= 4 && y <= 32, `patternIcon(${k}) M(${x},${y}) outside [6..76, 4..32]`);
    }
    for (const m of markup.matchAll(/\bL(-?[\d.]+)\s+(-?[\d.]+)/g)) {
      const x = Number(m[1]), y = Number(m[2]);
      assert.ok(x >= 6 && x <= 76 && y >= 4 && y <= 32, `patternIcon(${k}) L(${x},${y}) outside [6..76, 4..32]`);
    }
  }

  for (let i = 13; i <= 42; i += 1) {
    const k = `f${i}`;
    const markup = bs.fillPatternIcon(k, k);
    for (const m of markup.matchAll(/\b(x1|x2|y1|y2)="(-?[\d.]+)"/g)) {
      const v = Number(m[2]);
      assert.ok(v >= 3 && v <= 45, `fillPatternIcon(${k}) ${m[1]}=${v} outside [3..45]`);
    }
    for (const m of markup.matchAll(/\bM(-?[\d.]+)\s+(-?[\d.]+)/g)) {
      const x = Number(m[1]), y = Number(m[2]);
      assert.ok(x >= 3 && x <= 45 && y >= 6 && y <= 42, `fillPatternIcon(${k}) wave M(${x},${y}) outside safe box`);
    }
  }
});

test("PD-1132: slide-svg.js cloud shapes stay inside viewBox and board-studio.js pie handles single and >50% slices", () => {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(read("crates/consorsoffice-app/ui/slide-svg.js"))();
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  const api = host.__CONSORSOFFICE_CREATE_SLIDE_SVG__({
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    round2: (n) => Math.round(n * 100) / 100,
    normalizeHex6: (v, fb) => (/^[0-9a-fA-F]{6}$/.test(String(v || "")) ? String(v) : fb),
  });
  for (const shapeType of ["cloud", "cloudCallout"]) {
    const svg = api.buildShapeSvg(fakeDoc, { shapeType, w: 140, h: 90, fill: "DBEAFE", stroke: "2563EB", strokeWidthPt: 2 });
    const d = svg.children.find((c) => c.tag === "path").attrs.d;
    const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
    for (let i = 0; i < nums.length; i += 2) {
      assert.ok(nums[i] >= 0 && nums[i] <= 140, `${shapeType} x=${nums[i]} outside [0..140]`);
      assert.ok(nums[i + 1] >= 0 && nums[i + 1] <= 90, `${shapeType} y=${nums[i + 1]} outside [0..90]`);
    }
  }

  const boardSrc = read("crates/consorsoffice-app/ui/board-studio.js");
  const fnMatch = boardSrc.match(/function buildFallbackChartSvg\(doc, node\) \{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, "buildFallbackChartSvg present");
  const buildFallbackChartSvg = new Function(
    "CHART_PALETTE", "round2", "svgEl",
    fnMatch[0] + "; return buildFallbackChartSvg;"
  )(
    ["#2563EB", "#16A34A", "#EA580C"],
    (n) => Math.round(n * 100) / 100,
    (doc, tag, attrs = {}) => {
      const el = doc.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      return el;
    },
  );
  const single = buildFallbackChartSvg(fakeDoc, { w: 180, h: 120, chartType: "pie", series: [{ values: [100] }] });
  assert.equal(single.children.length, 1);
  assert.equal(single.children[0].tag, "circle", "single-slice pie draws full circle");
  const major = buildFallbackChartSvg(fakeDoc, { w: 180, h: 120, chartType: "pie", series: [{ values: [75, 25] }] });
  assert.equal(major.children.length, 2);
  assert.match(major.children[0].attrs.d, /\bA [\d.]+ [\d.]+ 0 1 1 /, "75% slice uses large-arc-flag=1");
  assert.match(major.children[1].attrs.d, /\bA [\d.]+ [\d.]+ 0 0 1 /, "25% slice uses large-arc-flag=0");
});
