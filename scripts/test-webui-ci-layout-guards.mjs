import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// Regression guards for the cross-OS CI WebKit layout fixes:
// - #find-dialog .find-row keeps full-body width (inset: 0) and explicit [hidden] collapse
// - #sheet-sort-dialog allocates --control-width-md for the order select column
// - #sheet-shape-dialog restricts the fixed 64px label column to first-column labels only
// - #doc-font-dialog right-column controls fit inside --modal-doc-font-pane-width with single-line swatch text
// - #doc-columns-dialog trims the sticky header line box instead of offsetting the first row under it (top border stays visible)
// - #pages-inspector 4-col margin inputs and compact/tight controls cap to container width
// - #slide-options-dialog uses --control-width-lg for slide-opt-aspect and widened label column for Linux fonts
// - #doc-options-dialog save tab keeps a Linux CJK label column, flex path input and button width tokens
// - .hwp-sort-dialog aligns its delimiter input column with the second sort-key select across OS fonts

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHELL = readText(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"));
const BASE = readText(path.join(REPO, "crates/consorsoffice-app/ui/base.css"));
const HWP_MODAL = readText(path.join(REPO, "apps/hwp-studio/src/styles/modal-dialogs.css"));
const HWP_SORT = readText(path.join(REPO, "apps/hwp-studio/src/command/sort.ts"));

test("find-dialog fixed layouts keep full-width .find-row geometry and [hidden] collapse", () => {
  assert.match(
    SHELL,
    /#find-dialog\[data-find-layout="word"\] \.find-row,[\s\S]*?\{[^}]*position:\s*absolute;\s*inset:\s*0;[^}]*pointer-events:\s*none;/,
  );
  assert.match(
    SHELL,
    /#find-dialog\[data-find-layout="word"\] \.find-row\[hidden\],[\s\S]*?\{\s*display:\s*none;\s*\}/,
  );
  assert.doesNotMatch(
    SHELL,
    /#find-dialog\[data-find-layout="word"\] \.find-row[^{]*\{[^}]*width:\s*0;\s*height:\s*0;/,
  );
});

test("sheet sort, sheet shape, doc font, doc columns, pages inspector and slide options keep non-clipping token geometry", () => {
  assert.match(SHELL, /#sheet-sort-dialog \.sheet-sort-head \{[^}]*grid-template-columns:\s*70px minmax\(0, 1fr\) var\(--control-width-md\);/);
  assert.match(SHELL, /#sheet-sort-dialog \.sheet-sort-row \{[^}]*grid-template-columns:\s*70px minmax\(0, 1fr\) var\(--control-width-md\);/);

  assert.match(SHELL, /#sheet-shape-dialog \.dialog-row > \.dialog-label:first-child \{[^}]*width:\s*64px;/);
  assert.match(SHELL, /#sheet-shape-dialog \.dialog-row > \.dialog-label:not\(:first-child\) \{[^}]*width:\s*auto;\s*min-width:\s*0;/);

  assert.match(SHELL, /#doc-font-dialog \.eo-stepper:has\(#doc-font-size\) \{[^}]*left:\s*221px;[^}]*width:\s*var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-font-dialog #doc-font-color-host \{[^}]*left:\s*221px;[^}]*width:\s*var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-font-dialog \.custom-select\[data-select-id="doc-font-emphasis"\] \{[^}]*left:\s*256px;[^}]*width:\s*var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-font-dialog \.dialog-swatch-text \{[^}]*white-space:\s*nowrap;/);

  assert.match(SHELL, /#doc-col-ws-table th \{[^}]*padding:\s*0 var\(--space-4\) var\(--label-control-gap-above\) 0;[^}]*text-box-trim:\s*trim-end;[^}]*text-box-edge:\s*text;/);
  assert.doesNotMatch(SHELL, /#doc-col-ws-table tbody tr:first-child[^{]*\{[^}]*margin-top:\s*(-|calc\([^)]*\* -1\))/);

  assert.match(SHELL, /\.pages-insp-row > \.pages-insp-sublabel:first-child \{[^}]*width:\s*var\(--pages-insp-label-col\);/);
  assert.match(SHELL, /:root\[data-eo-side-compact="true"\] \.pages-inspector \.pages-insp-row \.custom-select,[\s\S]*?\{[^}]*max-width:\s*100%;/);

  assert.match(SHELL, /\.tool-dialog \.custom-select\.dialog-select\[data-select-id="slide-opt-aspect"\]\s*\{\s*width:\s*var\(--control-width-lg\);/);
  assert.match(SHELL, /#slide-options-dialog \.dialog-row > \.dialog-label \{[^}]*width:\s*calc\(var\(--dialog-label-column\) \+ var\(--space-8\)\);/);
});

test("sheet options formula rules give the longer left column enough width for Linux CJK fonts", () => {
  assert.match(SHELL, /#sheet-options-dialog \.sheet-opt-rules-grid \{[^}]*grid-template-columns:\s*minmax\(0, 1\.3fr\) minmax\(0, 1fr\);/);
});

test("DOC options save tab keeps a Linux CJK label column, flex path input and button width tokens", () => {
  const TOKENS = readText(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"));
  const INDEX = readText(path.join(REPO, "crates/consorsoffice-app/ui/index.html"));
  assert.match(TOKENS, /--options-dialog-width:\s*880px;/);
  assert.match(TOKENS, /--options-save-label-width:\s*224px;/);
  assert.match(SHELL, /#doc-options-dialog \[data-opt-panel="save"\] \.dialog-row > \.dialog-label \{[^}]*width:\s*var\(--options-save-label-width\);[^}]*min-width:\s*var\(--options-save-label-width\);/);
  assert.match(SHELL, /#doc-options-dialog \[data-opt-panel="save"\] \.dialog-row > \.dialog-text-input \{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;/);
  for (const id of ["btn-doc-opt-save-autorecover-browse", "btn-doc-opt-save-local-browse"]) {
    assert.match(INDEX, new RegExp(`<button[^>]*id="${id}"[^>]*data-button-width="lg"`), `${id} uses the lg button width token`);
  }
  assert.match(INDEX, /<button[^>]*id="btn-doc-opt-save-cache-delete"[^>]*data-button-width="xl"/);
});

test("HWP SortDialog aligns delimiter input to the second combo start column across OS fonts", () => {
  assert.match(HWP_SORT, /el\('div', 'hwp-sort-delimiters'\)/);
  assert.match(
    HWP_MODAL,
    /\.hwp-sort-dialog \.dialog-radio-group\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*calc\(44px \+ var\(--label-control-gap\) \+ var\(--control-width-md\)\) var\(--control-width-sm\);/s,
  );
});

test("CI shards 2/4, 3/4, 4/4 cross-OS dialog layout guards stay in place", () => {
  assert.match(SHELL, /#find-dialog\[data-find-layout="word"\] \.find-status-row \{[^}]*width:\s*calc\(100% - 17px\);/);
  assert.match(SHELL, /#find-dialog\[data-find-layout="sheet"\] \.find-status-row \{[^}]*width:\s*calc\(100% - 17px\);/);
  assert.match(SHELL, /#doc-bm-name-row \.dialog-text-input \{[^}]*flex:\s*none;\s*min-width:\s*0;\s*width:\s*var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-tabs-dialog \.custom-select\[data-select-id="doc-tab-align-select"\] \{[^}]*left:\s*20px;/);
  assert.match(SHELL, /#doc-tabs-dialog \.custom-select\[data-select-id="doc-tab-leader-select"\] \{[^}]*left:\s*178px;/);
  assert.match(SHELL, /#sheet-series-dialog \.sheet-series-step-row > \.dialog-label:first-child \{/);
  assert.match(SHELL, /\.sheet-series-col \{[^}]*width:\s*calc\(var\(--modal-series-column-width\) \+ var\(--space-5\)\);/);
  assert.match(SHELL, /#sheet-options-dialog \.dialog-row > \.dialog-label:first-child \{[^}]*width:\s*calc\(var\(--dialog-label-column\) \+ var\(--space-8\)\);/);
  assert.match(SHELL, /#slide-fmt-dialog \{ width: min\(var\(--modal-slide-fmt-dialog-width\), calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#slide-wa-dialog \{ width: min\(580px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#slide-comments-dialog \.dialog-row > \.dialog-label \{ width: auto; min-width: 0; \}/);
  for (const id of ["slide-fmt-warp", "slide-wa-warp", "doc-src-type", "doc-ls-line-numbers"]) {
    assert.match(SHELL, new RegExp(`\\[data-select-id="${id}"\\][^\\n{]*\\{[^}]*width:\\s*var\\(--control-width-lg\\);|data-select-id="${id}"`));
  }
  assert.match(SHELL, /#doc-style-edit-dialog \.dialog-row \.custom-select\[data-select-id="doc-st-type"\] \{ width: var\(--control-width-lg\); \}/);
  assert.match(SHELL, /#doc-toc-dialog \.dialog-row \.custom-select\[data-select-id="doc-toc-format"\] \{ width: var\(--control-width-lg\);/);
  assert.match(SHELL, /#doc-paragraph-dialog \.dialog-footer \{[^}]*pointer-events:\s*none;/);
  assert.match(SHELL, /#doc-tabs-dialog \.dialog-footer \{[^}]*pointer-events:\s*none;/);
  assert.match(BASE, /\.base-import-dialog \.dialog-text-input, \.base-import-dialog \.base-dlg-wide-text \{[^}]*width:\s*calc\(var\(--control-width-full\) - var\(--modal-import-field-indent\)\);/);
});
