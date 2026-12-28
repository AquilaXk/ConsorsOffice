import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const stripComments = (css) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

function makeMockDockDoc({ gridWidth, copilotOpen, inspectorOpen, reviewOpen, thumbsOpen = false, rulerHidden = true }) {
  const props = new Map();
  const attrs = new Map();
  const el = (id, hidden, width) => ({
    id,
    hidden,
    dataset: {},
    offsetWidth: hidden ? 0 : width,
    getBoundingClientRect: () => ({ width: hidden ? 0 : width }),
    closest: () => null,
  });
  const elements = {
    "eo-copilot-shell": el("eo-copilot-shell", !copilotOpen, 320),
    "pages-inspector": el("pages-inspector", !inspectorOpen, 240),
    "doc-review-pane": el("doc-review-pane", !reviewOpen, 220),
    "print-preview-pane": el("print-preview-pane", true, 0),
    app: { dataset: { docRuler: rulerHidden ? "hidden" : "visible" } },
  };
  return {
    props,
    attrs,
    documentElement: {
      style: {
        setProperty: (k, v) => props.set(k, v),
      },
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    },
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => {
      if (sel === ".doc-studio-grid") return { clientWidth: gridWidth };
      if (sel === "#pages-thumbs:not([hidden])") return thumbsOpen ? {} : null;
      return null;
    },
  };
}

test("PD-531: syncRightDockOffset keeps Pages format panel usable beside Copilot across viewports", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd531-dock" });
  await flushAsyncTurns(8);
  const { syncRightDockOffset } = h.host.__CONSORSOFFICE_DOCKED_PANELS__;

  // Format panel only: full 260px, not dense.
  const onlyFormat = makeMockDockDoc({ gridWidth: 1280, copilotOpen: false, inspectorOpen: true, reviewOpen: false });
  syncRightDockOffset(onlyFormat);
  assert.equal(onlyFormat.props.get("--doc-side-width"), "260px");
  assert.equal(onlyFormat.attrs.get("data-eo-right-dock-dense"), undefined);

  // Copilot only: not dense, 260px baseline.
  const onlyCopilot = makeMockDockDoc({ gridWidth: 960, copilotOpen: true, inspectorOpen: false, reviewOpen: false });
  syncRightDockOffset(onlyCopilot);
  assert.equal(onlyCopilot.props.get("--doc-side-width"), "260px");
  assert.equal(onlyCopilot.attrs.get("data-eo-right-dock-dense"), undefined);

  // Format + Copilot at 1280px (gridWidth = 960px): Format stays 248px (never crushed to 80px).
  const both1280 = makeMockDockDoc({ gridWidth: 960, copilotOpen: true, inspectorOpen: true, reviewOpen: false });
  syncRightDockOffset(both1280);
  assert.equal(both1280.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(both1280.props.get("--doc-side-width"), "248px");

  // Format + Copilot at 1100px (gridWidth = 792px): Format stays >= 232px.
  const both1100 = makeMockDockDoc({ gridWidth: 792, copilotOpen: true, inspectorOpen: true, reviewOpen: false });
  syncRightDockOffset(both1100);
  assert.equal(both1100.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(both1100.props.get("--doc-side-width"), "232px");

  // Format + Review pane (without Copilot) keeps PD-527 2-track budget beside 794px paper.
  const reviewPair = makeMockDockDoc({ gridWidth: 1080, copilotOpen: false, inspectorOpen: true, reviewOpen: true, rulerHidden: false });
  syncRightDockOffset(reviewPair);
  assert.equal(reviewPair.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(reviewPair.props.get("--doc-side-width"), "133px");

  // Format + Review + Copilot keeps readable 180-220px tracks.
  const allThree = makeMockDockDoc({ gridWidth: 960, copilotOpen: true, inspectorOpen: true, reviewOpen: true });
  syncRightDockOffset(allThree);
  assert.equal(allThree.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(allThree.props.get("--doc-side-width"), "220px");

  // Dense-mode resizer clamps to 34vw (matching CSS) and keeps aria-valuenow synced.
  const { createResizerControl } = h.host.__CONSORSOFFICE_COPILOT_THREAD_VIEW__;
  h.host.innerWidth = 1280;
  h.document.documentElement.setAttribute("data-eo-right-dock-dense", "true");
  const resizer = createResizerControl({ document: h.document, minWidth: 280, maxWidth: 520, defaultWidth: 320 });
  resizer.apply(500);
  assert.equal(resizer.getWidth(), 435, "dense-mode Copilot width clamps at floor(1280 * 0.34) = 435px");
  resizer.apply(250);
  assert.equal(resizer.getWidth(), 260, "dense-mode Copilot width allows shrinking down to 260px");
  h.document.documentElement.removeAttribute("data-eo-right-dock-dense");
});

test("PD-531: Format panel hides [hidden] rows and aligns headers, tokens, and recent panels", () => {
  const shellCss = stripComments(readUi("shell.css"));
  const stylesCss = stripComments(readUi("styles.css"));
  const contentCss = stripComments(readUi("content.css"));
  const copilotCss = stripComments(readUi("copilot.css"));
  const tokensCss = stripComments(readUi("tokens.css"));
  const homeCss = stripComments(readUi("home.css"));

  // Hidden format rows must never leak past `.pages-insp-row { display: flex }`.
  assert.match(shellCss, /\.pages-insp-row\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(shellCss, /\.pages-insp-section\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(shellCss, /\.pages-insp-body\s*\{[^}]*overscroll-behavior:\s*contain;/);
  // Section direct-child buttons (e.g. #btn-pages-insp-setup) must not use flex-basis: 0 in a column flex container.
  assert.match(shellCss, /\.pages-insp-section\s*>\s*\.dialog-btn\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*height:\s*var\(--control-height-sm\);/);
  // Docked watch dialog shares the ribbon clearance rule.
  assert.match(shellCss, /#sheet-watch-dialog\.sheet-watch-docked\)\s*\{\s*top:\s*calc\(var\(--ribbon-titlebar-height\)/);

  // Side-panel headers align at 36px across Format/Review/Thumbs and Copilot.
  assert.match(contentCss, /\.doc-review-head\s*\{[^}]*height:\s*calc\(var\(--control-height-sm\)\s*\+\s*var\(--space-6\)\)/);
  assert.match(tokensCss, /--copilot-u-11:\s*36px;/);
  assert.match(copilotCss, /\.eo-copilot-head\s*\{[^}]*background:\s*var\(--ui-bg-light\);[^}]*border-bottom:\s*1px solid var\(--ui-border-light\);/s);

  // Copilot palette, radii, shadows, and typography map to existing tokens.css semantic tokens.
  const darkBlock = tokensCss.slice(tokensCss.lastIndexOf(':root[data-theme-effective="dark"]'));
  assert.match(tokensCss, /--copilot-background:\s*var\(--ui-surface\);/);
  assert.match(tokensCss, /--copilot-menu-shadow:\s*var\(--shadow-dropdown\);/);
  assert.match(tokensCss, /--copilot-radius-menu:\s*var\(--radius-lg\);/);
  assert.match(tokensCss, /--copilot-composer-radius:\s*var\(--radius-lg\);/);
  assert.match(darkBlock, /--copilot-background:\s*var\(--ui-bg\);/);
  assert.match(darkBlock, /--copilot-muted:\s*var\(--ui-surface-raised\);/);
  assert.match(darkBlock, /--copilot-popover:\s*var\(--ui-surface\);/);

  // Model settings dialog keeps single-line labels.
  assert.match(copilotCss, /#copilot-model-dialog \.dialog-label\s*\{[^}]*width:\s*104px;[^}]*white-space:\s*nowrap;/s);

  // Command palette, toast, print progress, recent documents, and update notice use tokens without duplicate drop-shadow filters.
  assert.doesNotMatch(stylesCss, /\.cp-panel\s*\{[^}]*filter:\s*drop-shadow/);
  assert.match(shellCss, /\.cp-panel\s*\{[^}]*border-radius:\s*var\(--radius-lg\);[^}]*box-shadow:\s*var\(--shadow-dialog\);/);
  assert.match(shellCss, /\.shell-toast\s*\{[^}]*right:\s*calc\(var\(--space-8\)\s*\+\s*var\(--right-dock-offset\)\);[^}]*border-radius:\s*var\(--radius-lg\);[^}]*box-shadow:\s*var\(--shadow-dialog\);/);
  assert.doesNotMatch(shellCss, /\.shell-toast\s*\{[^}]*filter:\s*drop-shadow/);
  assert.match(shellCss, /\.eo-print-progress\s*\{[^}]*border-radius:\s*var\(--radius-lg\);[^}]*box-shadow:\s*var\(--shadow-dialog\);/);
  assert.doesNotMatch(shellCss, /\.eo-print-progress\s*\{[^}]*filter:\s*drop-shadow/);
  assert.match(homeCss, /\.recent-documents-item\s*\{[^}]*border-radius:\s*var\(--radius-sm\);/);
  assert.match(homeCss, /\.update-notice\s*\{[^}]*border-radius:\s*var\(--radius-lg\);/);
  assert.match(homeCss, /\.update-notice__button\s*\{[^}]*border-radius:\s*var\(--button-radius\);/);
});

test("PD-772: format/copilot coexistence rules and new-window chrome stay on shared tokens", () => {
  const shellCss = stripComments(readUi("shell.css"));
  const stylesCss = stripComments(readUi("styles.css"));
  const contentCss = stripComments(readUi("content.css"));
  const homeCss = stripComments(readUi("home.css"));
  const tokensCss = stripComments(readUi("tokens.css"));
  const html = readUi("index.html");

  // Format panel keeps its own grid track beside Copilot; dense Copilot keeps the 260px floor and 34vw cap.
  assert.match(contentCss, /\.doc-studio-grid:has\(> #pages-inspector:not\(\[hidden\]\)\)\s*\{\s*grid-template-columns:\s*20px minmax\(0,\s*1fr\) var\(--doc-side-width,\s*260px\);\s*\}/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row > \.eo-copilot-shell\s*\{\s*width:\s*min\(var\(--copilot-width,\s*320px\),\s*34vw\);\s*min-width:\s*260px;\s*\}/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row:has\(> #print-preview-pane:not\(\[hidden\]\)\):has\(> #eo-copilot-shell:not\(\[hidden\]\)\) > \.eo-copilot-shell\s*\{\s*width:\s*min\(var\(--copilot-width,\s*320px\),\s*clamp\(260px,\s*28vw,\s*320px\)\);\s*min-width:\s*260px;\s*\}/);
  assert.match(shellCss, /\.pages-insp-row > \.pages-insp-sublabel:first-child\s*\{\s*flex:\s*0 0 var\(--pages-insp-label-col\);\s*width:\s*var\(--pages-insp-label-col\);\s*text-align:\s*right;\s*\}/);

  // All dialogs use the shared kit shell; the command palette keeps its overlay modal shell.
  const dialogs = [...html.matchAll(/<dialog\b[^>]*\bid="([^"]+)"[^>]*>/g)];
  assert.ok(dialogs.length >= 180, `dialog census shrank: ${dialogs.length}`);
  const nonKit = dialogs.filter(([tag]) => !/\bclass="[^"]*\btool-dialog\b/.test(tag) && !/\bclass="[^"]*\bcp-overlay\b/.test(tag));
  assert.deepEqual(nonKit.map((match) => match[1]), [], "dialogs must use .tool-dialog or the command palette overlay");

  // New-window chrome keeps the existing token family: no new panel/window token block, no literal drop-shadow filter.
  assert.doesNotMatch(tokensCss, /--(?:panel|window)-[a-z0-9-]+:/);
  for (const css of [shellCss, stylesCss, contentCss, homeCss]) {
    assert.doesNotMatch(css, /\.(?:cp-panel|shell-toast|eo-print-progress|update-notice)[^{]*\{[^}]*filter:\s*drop-shadow/s);
  }
});
