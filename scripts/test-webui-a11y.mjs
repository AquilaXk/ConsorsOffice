import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryStorage, typeIntoDocParagraph } from "./test-support/modules.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { enhanceControlGallery, installControlGallery } from "./test-support/control-gallery.mjs";

// Keyboard and shell fixes: one Tab stop per dropdown, the recent-documents modal, the outline dialog,
// start-window restore, the Hangul embed's blind tools and the start screen's right-click guard.

const key = (type, k, extra = {}) => ({ type, key: k, preventDefault() {}, stopPropagation() {}, ...extra });
const RECENT = [{ id: "a1", name: "예산.xlsx", kind: "SHEET" }, { id: "b2", name: "계획.hwpx", kind: "HWP" }];

function recentShell() {
  const commands = {};
  for (const name of [
    "open_document_window", "open_file_in_new_window", "take_pending_open", "report_window_state", "close_current_window",
    "clear_recent_documents", "open_recent_document", "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app",
  ]) commands[name] = () => null;
  commands.list_recent_documents = () => RECENT;
  return commands;
}

test("a custom select is one Tab stop: the native select is out of the tab order and the accessibility tree", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-a11y-select" });
  await flushAsyncTurns(10);
  const select = document.getElementById("slide-aspect-select");
  assert.equal(select.tabIndex, -1);
  assert.equal(select.getAttribute("aria-hidden"), "true");
  assert.ok(select.parentElement.querySelector(".custom-select-trigger").getAttribute("aria-label"), "the trigger carries the label");
});

test("the control gallery keeps aria-haspopup, aria-expanded and labels on every combo, colour toggle, stepper and menu", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-control-gallery" });
  await flushAsyncTurns(10);
  const root = installControlGallery(h.document);
  enhanceControlGallery(h.host, h.document);

  const triggers = root.querySelectorAll(".custom-select-trigger");
  assert.equal(triggers.length, 3, "closed, disabled and open combos");
  for (const trigger of triggers) {
    assert.equal(trigger.getAttribute("aria-haspopup"), "listbox");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok((trigger.getAttribute("aria-label") || "").length > 0, "every combo trigger has a name");
  }
  const disabled = root.querySelector("#gallery-combo-disabled").parentElement;
  assert.equal(disabled.classList.contains("disabled"), true);
  assert.equal(disabled.querySelector(".custom-select-trigger").disabled, true);
  const openTrigger = root.querySelector("#gallery-combo-open").parentElement.querySelector(".custom-select-trigger");
  openTrigger.dispatchEvent({ type: "mousedown", target: openTrigger });
  assert.equal(openTrigger.getAttribute("aria-expanded"), "true");
  openTrigger.dispatchEvent({ type: "keydown", key: "Escape", target: openTrigger });
  assert.equal(openTrigger.getAttribute("aria-expanded"), "false");
  assert.equal(h.document.activeElement, openTrigger, "Escape returns focus to the combo trigger");

  for (const toggle of root.querySelectorAll("[data-color-toggle]")) {
    const panel = root.querySelector(`#${toggle.getAttribute("aria-controls")}`);
    assert.ok(panel, "the colour toggle points at its palette");
    assert.ok(toggle.getAttribute("aria-haspopup"), "the colour toggle declares its popup");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.ok((toggle.getAttribute("aria-label") || toggle.getAttribute("title") || "").length > 0, "the colour toggle has a name");
    assert.equal(panel.getAttribute("role"), "group");
    assert.ok(panel.getAttribute("aria-label"), "the palette has a name");
  }

  const inputs = root.querySelectorAll('input[type="number"]');
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    const box = input.parentElement;
    assert.equal(box.classList.contains("eo-stepper"), true);
    assert.ok((input.getAttribute("aria-label") || "").length > 0, "the stepper field has a name");
    for (const button of box.querySelectorAll(".eo-stepper-button")) {
      assert.ok((button.getAttribute("aria-label") || "").length > 0, "each step button has a name");
    }
  }
  assert.equal(root.querySelectorAll(".eo-stepper .dialog-unit").length, 2, "both steppers keep their unit inside the frame");
  const unitSection = root.querySelector('[data-gallery-section="stepper"]');
  const directUnits = [...unitSection.querySelectorAll(".dialog-unit")].filter((unit) => !unit.parentNode.classList.contains("eo-stepper"));
  assert.deepEqual(directUnits, [], "no unit sits outside its stepper frame");

  const menuTrigger = root.querySelector("#gallery-menu-trigger");
  const menu = root.querySelector(`#${menuTrigger.getAttribute("aria-controls")}`);
  assert.equal(menuTrigger.getAttribute("aria-haspopup"), "menu");
  assert.equal(menuTrigger.getAttribute("aria-expanded"), "true");
  assert.ok(menuTrigger.getAttribute("aria-label"));
  assert.equal(menu.getAttribute("role"), "menu");
  assert.ok(menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]').length >= 3);
  for (const item of menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')) {
    assert.ok((item.textContent || "").trim().length > 0, "every menu item has a label");
  }
  const submenu = menu.querySelector(".md-sub");
  assert.ok(submenu, "the theme submenu is in the menu");
  const subArrow = submenu.querySelector(":scope > .md-arrow");
  assert.ok(subArrow?.querySelector("svg path"), "the submenu carries the common chevron-right icon");
  assert.equal(subArrow.querySelector("svg path").getAttribute("d"), "M9 5.5L15.5 12L9 18.5");
  assert.equal(submenu.querySelector(":scope > .md-sub-panel [role='menuitemradio'][aria-checked='true'] .md-label")?.textContent, "밝게");
});

test("the recent-documents dialog traps Tab, makes the page inert and hands focus back on close", async () => {
  const { document, userClick } = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-recent", shellCommands: recentShell() });
  await flushAsyncTurns(10);
  const opener = document.getElementById("recent-dialog-open");
  opener.focus();
  userClick(opener);
  await flushAsyncTurns();
  const dialog = document.querySelector(".recent-documents-dialog");
  const overlay = document.querySelector(".modal-overlay");
  const others = Array.from(document.body.children).filter((el) => el !== overlay);
  assert.ok(others.length > 0 && others.every((el) => el.inert === true), "everything behind the dialog is inert");
  const stops = dialog.querySelectorAll("button").filter((el) => !el.disabled);
  stops[stops.length - 1].focus();
  document.dispatchEvent(key("keydown", "Tab"));
  assert.equal(document.activeElement, stops[0], "Tab from the last control wraps to the first");
  document.dispatchEvent(key("keydown", "Tab", { shiftKey: true }));
  assert.equal(document.activeElement, stops[stops.length - 1], "Shift+Tab from the first wraps to the last");
  document.dispatchEvent(key("keydown", "Escape"));
  await flushAsyncTurns();
  assert.ok(others.every((el) => !el.inert), "closing lifts the inert state");
  assert.equal(document.activeElement, opener, "focus returns to the opener");
});

test("outline entries are keyboard operable: arrows move, Enter picks while docked, and Escape closes the panel", async () => {
  const { document, sandbox, userClick } = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-a11y-outline" });
  await flushAsyncTurns(10);
  const list = document.getElementById("outline-list");
  const rows = () => list.querySelectorAll(".outline-item");
  assert.ok(rows().length >= 1);
  assert.equal(list.getAttribute("role"), "listbox");
  assert.equal(rows().filter((r) => r.tabIndex === 0).length, 1, "one roving tab stop");
  const dialog = document.getElementById("outline-dialog");
  userClick(document.getElementById("status-studio-pos"));
  assert.equal(Boolean(dialog.open), true);
  assert.equal(dialog.hasAttribute("data-eo-modal"), false);
  rows()[0].focus();
  if (rows().length > 1) {
    list.dispatchEvent(key("keydown", "ArrowDown", { target: rows()[0] }));
    assert.equal(document.activeElement, rows()[1]);
  }
  const current = document.activeElement;
  list.dispatchEvent(key("keydown", "Enter", { target: current }));
  await flushAsyncTurns();
  assert.equal(Boolean(dialog.open), true, "picking an entry keeps the non-modal docked outline open");
  sandbox.dispatchWindowKeydown({ key: "Escape" });
  await flushAsyncTurns();
  assert.equal(Boolean(dialog.open), false, "Escape closes the docked outline panel");
});

test("the start window does not restore a recovery record; a document window does", async () => {
  const storage = createMemoryStorage();
  const first = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-restore", localStorage: storage });
  typeIntoDocParagraph(first.document, "복원되면 안 되는 문단");
  first.advanceTimers(5000);
  await flushAsyncTurns(10);
  assert.ok(storage.getItem("consorsoffice.workspace.autosave.v1.w-a11y-restore"), "a record exists for the window id");
  const start = await createWorkspaceHarness({ search: "?module=START&win=w-a11y-restore", localStorage: storage, shellCommands: recentShell() });
  await flushAsyncTurns(10);
  assert.doesNotMatch(start.document.getElementById("status-command-feedback").textContent, /복원/);
  assert.doesNotMatch(start.document.getElementById("doc-editor").textContent, /복원되면 안 되는 문단/);
  const doc = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-restore", localStorage: storage });
  await flushAsyncTurns(10);
  assert.match(doc.document.getElementById("status-command-feedback").textContent, /복원/);
});

test("with the embedded Hangul editor active, 개인정보 지우기 and 보안 점검 do not apply", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-embed" });
  const { studioCommandApplies } = document.defaultView.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__;
  assert.equal(studioCommandApplies("scrub-pii", "HWP_EMBED"), false);
  assert.equal(studioCommandApplies("security-audit", "HWP_EMBED"), false);
  assert.equal(studioCommandApplies("scrub-pii", "DOC"), true);
  assert.equal(studioCommandApplies("studio-save", "HWP_EMBED"), true);
});

test("the start screen blocks the web view's right-click menu", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=START&win=w-a11y-ctx", shellCommands: recentShell() });
  await flushAsyncTurns(10);
  const home = document.getElementById("home-screen");
  assert.equal(!home.dispatchEvent({ type: "contextmenu", target: home }), true);
});
