import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

function countSubtreeElements(node) {
  let count = node?.nodeType === 1 ? 1 : 0;
  for (const child of node?.childNodes || []) {
    count += countSubtreeElements(child);
  }
  return count;
}

test("initial boot keeps all static <dialog> templates unhydrated across DOC, SHEET, and SLIDE", async () => {
  for (const mod of ["DOC", "SHEET", "SLIDE"]) {
    const { document, host } = await createWorkspaceHarness({ search: `?module=${mod}&win=w-lazy-boot-${mod}` });
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    assert.ok(lazy, "dialog-lazy registry is loaded");
    const stats = lazy.stats(document);
    assert.ok(stats.totalLazy >= 180, `${mod}: expected >= 180 lazy dialogs, got ${stats.totalLazy}`);
    assert.equal(stats.hydrated, 0, `${mod}: 0 static dialogs should hydrate during boot`);
    assert.equal(stats.pending, stats.totalLazy, `${mod}: all static dialogs should stay pending at boot`);

    const totalEls = countSubtreeElements(document.documentElement);
    assert.ok(totalEls < 10000, `${mod}: live initial DOM should stay below 10,000 elements, got ${totalEls}`);

    for (const dlg of document.querySelectorAll("dialog")) {
      assert.equal(dlg.parentElement?.tagName, "BODY", `${mod}: ${dlg.id} must stay a direct child of BODY`);
    }
  }
});

test("hydrating one dialog mounts only its subtree, removes <template>, and enhances widgets idempotently", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=DOC&win=w-lazy-single" });
  const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
  const before = lazy.stats(document);
  assert.equal(before.hydrated, 0);

  // Querying the dialog shell itself must NOT hydrate it.
  const shell = document.getElementById("doc-paragraph-dialog");
  assert.ok(shell);
  assert.equal(lazy.isPending("doc-paragraph-dialog", document), true);
  assert.equal(document.querySelector("#doc-paragraph-dialog"), shell);
  assert.equal(document.querySelector("#doc-paragraph-dialog[open]"), null);
  assert.equal(lazy.isPending("doc-paragraph-dialog", document), true);

  // Querying a nonexistent ID must NOT hydrate any dialog.
  assert.equal(document.getElementById("definitely-missing-element-id"), null);
  assert.equal(lazy.stats(document).hydrated, 0);

  // Opening via showModal() hydrates ONLY doc-paragraph-dialog.
  shell.showModal();
  const after = lazy.stats(document);
  assert.equal(after.hydrated, 1);
  assert.equal(after.pending, before.totalLazy - 1);
  assert.equal(lazy.isHydrated("doc-paragraph-dialog", document), true);
  assert.equal(shell.querySelector("template"), null, "template node is removed after hydration");
  assert.ok(document.getElementById("doc-paragraph-align"), "inner select is live after hydration");
  assert.ok(shell.querySelector(".custom-select"), "custom-select enhanced on hydrated dialog");
  assert.ok(shell.querySelector(".eo-stepper"), "number-stepper enhanced on hydrated dialog");

  // Re-opening is idempotent and does not duplicate enhanced wrappers.
  const customSelectCount = shell.querySelectorAll(".custom-select").length;
  const stepperCount = shell.querySelectorAll(".eo-stepper").length;
  shell.close();
  lazy.hydrateDialog("doc-paragraph-dialog", document);
  shell.showModal();
  assert.equal(shell.querySelectorAll(".custom-select").length, customSelectCount);
  assert.equal(shell.querySelectorAll(".eo-stepper").length, stepperCount);
  shell.close();
});

test("deferred per-dialog bind callbacks and state updates apply cleanly on first hydration", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=DOC&win=w-lazy-hooks" });
  const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;

  // About dialog stays dormant until opened, yet still shows its close button and version on hydration.
  assert.equal(lazy.isPending("about-dialog", document), true);
  const aboutDlg = document.getElementById("about-dialog");
  aboutDlg.showModal();
  assert.equal(lazy.isHydrated("about-dialog", document), true);
  assert.equal(aboutDlg.open, true);
  document.getElementById("btn-about-close").click();
  assert.equal(aboutDlg.open, false, "deferred about-dialog close handler works on first open");

  // onHydrate on an already-hydrated dialog runs immediately; on missing id is a no-op.
  let immediateCalls = 0;
  lazy.onHydrate("about-dialog", () => { immediateCalls += 1; }, document);
  lazy.onHydrate("nonexistent-dialog-id", () => { immediateCalls += 100; }, document);
  assert.equal(immediateCalls, 1);

  // Transparent inner-ID demand hydration works for dialogs opened via direct DOM lookup.
  assert.equal(lazy.isPending("export-dialog", document), true);
  const exportSelect = document.getElementById("export-format-select");
  assert.ok(exportSelect, "getElementById on inner ID hydrates owning dialog");
  assert.equal(lazy.isHydrated("export-dialog", document), true);
  assert.equal(lazy.stats(document).hydrated, 2);

  // Transparent descendant selector demand hydration works for `#dialog-id ...`.
  assert.equal(lazy.isPending("doc-font-dialog", document), true);
  const fontTabs = document.querySelectorAll("#doc-font-dialog [data-font-tab]");
  assert.ok(fontTabs.length >= 2, "descendant selector hydrates owning dialog");
  assert.equal(lazy.isHydrated("doc-font-dialog", document), true);
  assert.equal(lazy.stats(document).hydrated, 3);
  await flushAsyncTurns(2);
});

test("Pages flavor dialog titles apply on hydration without eagerly hydrating dialogs at boot", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=DOC&flavor=pages&win=w-lazy-pages" });
  const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
  assert.equal(lazy.stats(document).hydrated, 0, "Pages boot does not eagerly hydrate flavor-labeled dialogs");
  assert.equal(lazy.isPending("doc-bookmark-dialog", document), true);

  const titleEl = document.getElementById("doc-bookmark-title");
  assert.equal(titleEl?.textContent, "북마크", "Pages flavor title syncs on first hydration");
  assert.equal(document.getElementById("doc-bm-list")?.getAttribute("aria-label"), "북마크 목록");
  assert.equal(lazy.stats(document).hydrated, 1);
});
