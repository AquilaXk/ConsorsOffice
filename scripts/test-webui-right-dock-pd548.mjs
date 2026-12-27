import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const stripComments = (css) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

function makeDockDoc({ gridWidth, inspector = false, review = false, copilot = false, print = false, rulerHidden = true, thumbs = false, paneWidth = 100 }) {
  const props = new Map();
  const attrs = new Map();
  const el = (id, width) => ({
    id,
    hidden: true,
    dataset: {},
    offsetWidth: 0,
    getBoundingClientRect: () => ({ width: 0 }),
    closest: () => null,
    ...(width ? { hidden: false, offsetWidth: width, getBoundingClientRect: () => ({ width }) } : {}),
  });
  const elements = {
    "eo-copilot-shell": el("eo-copilot-shell", copilot ? paneWidth : 0),
    "pages-inspector": el("pages-inspector", inspector ? paneWidth : 0),
    "doc-review-pane": el("doc-review-pane", review ? paneWidth : 0),
    "print-preview-pane": el("print-preview-pane", print ? paneWidth : 0),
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
      if (sel === "#pages-thumbs:not([hidden])") return thumbs ? {} : null;
      return null;
    },
  };
}

test("PD-548: syncRightDockOffset marks every multi-pane dock dense and keeps narrow side tracks inside the stage", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd548-dock" });
  await flushAsyncTurns(8);
  const { syncRightDockOffset } = h.host.__CONSORSOFFICE_DOCKED_PANELS__;

  const onlyInspector = makeDockDoc({ gridWidth: 1100, inspector: true });
  syncRightDockOffset(onlyInspector);
  assert.equal(onlyInspector.props.get("--doc-side-width"), "260px");
  assert.equal(onlyInspector.attrs.get("data-eo-right-dock-dense"), undefined);
  assert.equal(onlyInspector.attrs.get("data-eo-side-compact"), undefined);
  assert.equal(onlyInspector.attrs.get("data-eo-side-tight"), undefined);
  assert.equal(onlyInspector.props.get("--right-dock-offset"), "100px");

  const inspectorPrint = makeDockDoc({ gridWidth: 814, inspector: true, print: true });
  syncRightDockOffset(inspectorPrint);
  assert.equal(inspectorPrint.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(inspectorPrint.props.get("--doc-side-width"), "232px");
  assert.equal(inspectorPrint.attrs.get("data-eo-side-compact"), undefined);
  assert.equal(inspectorPrint.props.get("--right-dock-offset"), "200px");

  const reviewPairNarrow = makeDockDoc({ gridWidth: 900, inspector: true, review: true });
  syncRightDockOffset(reviewPairNarrow);
  assert.equal(reviewPairNarrow.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(reviewPairNarrow.props.get("--doc-side-width"), "128px");
  assert.equal(reviewPairNarrow.attrs.get("data-eo-side-compact"), "true");
  assert.equal(reviewPairNarrow.attrs.get("data-eo-side-tight"), "true");
  assert.ok(128 * 2 <= 900, "two 128px side tracks leave paper width inside a 900px stage");

  const reviewPrint = makeDockDoc({ gridWidth: 814, inspector: true, review: true, print: true });
  syncRightDockOffset(reviewPrint);
  assert.equal(reviewPrint.props.get("--doc-side-width"), "128px");
  assert.equal(reviewPrint.attrs.get("data-eo-side-compact"), "true");
  assert.equal(reviewPrint.attrs.get("data-eo-side-tight"), "true");
  assert.equal(reviewPrint.props.get("--right-dock-offset"), "300px");

  const allFourWide = makeDockDoc({ gridWidth: 528, inspector: true, review: true, copilot: true, print: true });
  syncRightDockOffset(allFourWide);
  assert.equal(allFourWide.props.get("--doc-side-width"), "150px");
  assert.equal(allFourWide.attrs.get("data-eo-side-compact"), "true");
  assert.equal(allFourWide.attrs.get("data-eo-side-tight"), "true");
  assert.equal(allFourWide.props.get("--right-dock-offset"), "400px");

  // Below the desktop window minimum the track safety clamp shrinks both sidebars before they can overlap an outer pane.
  const allFourNarrow = makeDockDoc({ gridWidth: 342, inspector: true, review: true, copilot: true, print: true });
  syncRightDockOffset(allFourNarrow);
  const narrowSide = parseFloat(allFourNarrow.props.get("--doc-side-width"));
  assert.equal(narrowSide, 147);
  assert.ok(narrowSide * 2 <= 342 - 48, `side tracks keep 48px paper clearance: ${narrowSide}`);

  const externalPair = makeDockDoc({ gridWidth: 494, copilot: true, print: true });
  syncRightDockOffset(externalPair);
  assert.equal(externalPair.attrs.get("data-eo-right-dock-dense"), "true");
  assert.equal(externalPair.props.get("--right-dock-offset"), "200px");

  const closedReview = makeDockDoc({ gridWidth: 1100, inspector: true });
  syncRightDockOffset(closedReview);
  assert.equal(closedReview.attrs.get("data-eo-right-dock-dense"), undefined);
  assert.equal(closedReview.attrs.get("data-eo-side-compact"), undefined);
  assert.equal(closedReview.attrs.get("data-eo-side-tight"), undefined);
  assert.equal(closedReview.props.get("--doc-side-width"), "260px");
});

test("PD-548: right dock CSS wraps narrow toolbars/rows and overrides outer :has panel widths", () => {
  const shellCss = stripComments(readUi("shell.css"));
  const contentCss = stripComments(readUi("content.css"));

  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row > \.print-preview-pane\s*\{\s*width:\s*min\(300px, 26vw\);\s*min-width:\s*220px;\s*\}/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row > \.eo-copilot-shell\s*\{\s*width:\s*min\(var\(--copilot-width, 320px\), 34vw\);\s*min-width:\s*260px;\s*\}/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row:has\(> #eo-copilot-shell:not\(\[hidden\]\)\) > \.print-preview-pane\s*\{/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row:has\(> #print-preview-pane:not\(\[hidden\]\)\) > \.eo-copilot-shell\s*\{/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] \.workspace-stage-row:has\(> #print-preview-pane:not\(\[hidden\]\)\):has\(> #eo-copilot-shell:not\(\[hidden\]\)\) > \.print-preview-pane\s*\{\s*width:\s*clamp\(220px, 24vw, 286px\);/);
  assert.match(shellCss, /\.print-preview-group\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(shellCss, /:root\[data-eo-side-compact="true"\] \.pages-inspector \.doc-review-head,[^{]*:root\[data-eo-side-compact="true"\] \.doc-review-pane \.doc-review-head\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(shellCss, /:root\[data-eo-side-compact="true"\] \.pages-inspector \.pages-insp-tabs\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(shellCss, /:root\[data-eo-side-compact="true"\] \.pages-inspector \.pages-insp-tab\s*\{[^}]*flex:\s*1 0 auto;[^}]*max-width:\s*100%;/);
  assert.match(shellCss, /:root\[data-eo-side-tight="true"\] \.pages-inspector \.pages-insp-row\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(shellCss, /:root\[data-eo-right-dock-dense="true"\] :is\(#doc-select-dialog,[^)]*#sheet-watch-dialog\.sheet-watch-docked\) \.dialog-row\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(contentCss, /\.doc-review-pane \.doc-review-head\s*\{[^}]*flex-wrap:\s*wrap;[^}]*height:\s*auto;/);
});
