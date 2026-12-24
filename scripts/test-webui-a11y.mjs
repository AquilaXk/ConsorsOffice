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

test("dialog labels, aria references and menu names have no orphans or dead targets", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-contract" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateAll?.(document);

  for (const label of document.querySelectorAll("label[for]")) {
    const target = document.getElementById(label.getAttribute("for"));
    assert.ok(target, `label for ${label.getAttribute("for")} resolves`);
    assert.ok(/^(INPUT|SELECT|TEXTAREA|OUTPUT|METER|PROGRESS)$/.test(target.tagName), `${label.getAttribute("for")} is labelable`);
  }
  for (const label of document.querySelectorAll("label")) {
    if (label.hasAttribute("for")) continue;
    assert.ok(label.querySelector("input, select, textarea"), `label "${label.textContent.trim()}" contains a control`);
  }
  for (const attr of ["aria-labelledby", "aria-controls", "aria-describedby", "aria-owns", "aria-activedescendant"]) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      const raw = el.getAttribute(attr);
      assert.ok(raw.trim().length > 0, `${attr} on ${el.id || el.tagName} is not empty`);
      for (const id of raw.split(/\s+/)) assert.ok(document.getElementById(id), `${attr} target ${id} exists`);
    }
  }
  for (const el of document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"], [role="toolbar"], [role="tablist"], [role="radiogroup"]')) {
    assert.ok(
      (el.getAttribute("aria-label") || "").trim() || (el.getAttribute("aria-labelledby") || "").trim(),
      `${el.getAttribute("role")} ${el.id || el.className} has a name`,
    );
  }
  const slideAction = document.getElementById("slide-action-dialog");
  for (const tab of slideAction.querySelectorAll("[data-sa-tab]")) {
    assert.ok(document.getElementById(tab.getAttribute("aria-controls")), `${tab.id} controls an existing pane`);
  }
  assert.equal(document.getElementById("doc-hwp-pic-file").getAttribute("aria-labelledby"), "doc-hwp-pic-label doc-hwp-pic-file");
  assert.equal(document.getElementById("doc-link-current-list").getAttribute("aria-labelledby"), "doc-link-current-list-label");
  assert.equal(document.getElementById("sheet-link-list").getAttribute("aria-labelledby"), "sheet-link-list-label");
});

test("visible access keys resolve to their own control, with no duplicate explicit binding", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-keys-contract" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
  lazy.hydrateAll?.(document);
  const visible = (dialog, el) => {
    if (!dialog.contains(el)) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.hasAttribute?.("hidden")) return false;
      if (/display\s*:\s*none/i.test(node.getAttribute?.("style") || "")) return false;
    }
    return true;
  };
  for (const dialog of document.querySelectorAll("dialog")) {
    for (const el of dialog.querySelectorAll("[data-accesskey]")) {
      if (!visible(dialog, el)) continue;
      const key = String(el.getAttribute("data-accesskey") || "").toLowerCase();
      assert.match(key, /^[a-z]$/, `${dialog.id} has one letter access key`);
      const hit = lazy.resolveAccessKey(dialog, key);
      assert.ok(hit?.target, `${dialog.id} ${key} resolves`);
      const expected = el.tagName === "SELECT" && el.id
        ? dialog.querySelector(`.custom-select[data-select-id="${el.id}"] .custom-select-trigger`) || el
        : el;
      assert.equal(hit.target, expected, `${dialog.id} ${key} reaches ${el.id || el.tagName} without a duplicate`);
    }
  }
  const font = document.getElementById("doc-font-dialog");
  assert.equal(document.getElementById("btn-doc-font-bold").hasAttribute("data-accesskey"), false, "bold does not steal below-subscript Alt+B");
  assert.equal(lazy.resolveAccessKey(font, "b")?.target, document.getElementById("doc-font-sub"));
});

test("empty or damaged labels are cleaned on combos, steppers and colour palettes", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-clean-labels" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");
  editor.innerHTML = `
    <label for="a11y-clean-select">색</label>
    <select id="a11y-clean-select" class="dialog-select"><option value="red" selected>빨강</option><option value="blue">파랑</option></select>
    <select id="a11y-clean-unlabeled" class="dialog-select"><option value="red" selected>빨강</option></select>
    <label for="a11y-clean-step">너비</label>
    <input id="a11y-clean-step" type="number" aria-label=" \u0000\u0007 " value="1" />
  `;
  host.__CONSORSOFFICE_CUSTOM_SELECT__.enhanceCustomSelects(document);
  const select = document.getElementById("a11y-clean-select");
  const trigger = select.parentElement.querySelector(".custom-select-trigger");
  const menu = select.parentElement.querySelector(".custom-select-menu");
  assert.equal(trigger.getAttribute("aria-label"), "색: 빨강");
  assert.equal(menu.getAttribute("aria-label"), "색");
  select.setAttribute("aria-label", " \u0000 ");
  host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect(select);
  assert.equal(trigger.getAttribute("aria-label"), "색: 빨강", "a blank aria-label falls back to the label text");
  assert.equal(menu.getAttribute("aria-label"), "색");

  const unlabeled = document.getElementById("a11y-clean-unlabeled");
  const unlabeledRoot = unlabeled.parentElement;
  const unlabeledTrigger = unlabeledRoot.querySelector(".custom-select-trigger");
  const unlabeledMenu = unlabeledRoot.querySelector(".custom-select-menu");
  assert.equal(unlabeledTrigger.hasAttribute("aria-label"), false, "no empty name is invented");
  assert.equal(unlabeledMenu.hasAttribute("aria-label"), false);
  unlabeled.setAttribute("aria-label", "\u0000 초깃값\u0007 ");
  host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect(unlabeled);
  assert.equal(unlabeledTrigger.getAttribute("aria-label"), "초깃값: 빨강");
  assert.equal(unlabeledMenu.getAttribute("aria-label"), "초깃값");
  unlabeled.setAttribute("aria-label", "   ");
  host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect(unlabeled);
  assert.equal(unlabeledTrigger.hasAttribute("aria-label"), false, "clearing the label removes the stale name");
  assert.equal(unlabeledMenu.hasAttribute("aria-label"), false);

  host.__CONSORSOFFICE_NUMBER_STEPPER__.enhanceNumberFields(document, editor);
  const step = document.getElementById("a11y-clean-step");
  const buttons = Array.from(step.closest(".eo-stepper").querySelectorAll(".eo-stepper-button"));
  assert.deepEqual(buttons.map((b) => b.getAttribute("aria-label")), ["너비 크게", "너비 작게"]);

  const makeHost = (id, title, inputLabel, panelId) => {
    const hostEl = document.createElement("div");
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-color-toggle", "");
    if (id) button.id = id;
    if (title !== null) button.title = title;
    if (title !== null) button.setAttribute("aria-label", title);
    const input = document.createElement("input");
    input.type = "color";
    if (inputLabel !== null) input.setAttribute("aria-label", inputLabel);
    const panel = document.createElement("div");
    panel.className = "sb-hl-palette";
    if (panelId) panel.id = panelId;
    hostEl.appendChild(button);
    hostEl.appendChild(input);
    hostEl.appendChild(panel);
    document.body.appendChild(hostEl);
    return { hostEl, button, panel };
  };
  const empty = makeHost("a11y-empty-color", " \u0000 ", " \u0007 ", null);
  host.__CONSORSOFFICE_COLOR_PICKER__.setupColorPicker(empty.hostEl, () => {});
  assert.equal(empty.panel.hasAttribute("aria-label"), false, "a blank colour label leaves no empty name");
  assert.equal(empty.button.hasAttribute("aria-controls"), false, "a palette without an id leaves no dead aria-controls");
  const named = makeHost("a11y-named-color", "\u0000 글꼴 색\u0007 ", null, "a11y-named-color-palette");
  host.__CONSORSOFFICE_COLOR_PICKER__.setupColorPicker(named.hostEl, () => {});
  assert.equal(named.panel.getAttribute("aria-label"), "글꼴 색");
  assert.equal(named.button.getAttribute("aria-controls"), "a11y-named-color-palette");
});

test("damaged or empty alt text is dropped before it reaches accessibility attributes", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-alt-clean" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  const open = host.__CONSORSOFFICE_FILE_OPEN_UTILS__;

  const emptyChart = model.chartSpec({ chartType: "column", title: "차트", categories: ["가"], series: [{ name: "값", values: [1] }], alt: " \u0000\u0007 " });
  assert.equal(emptyChart.attrs["aria-label"], undefined);
  assert.equal(emptyChart.data.eoAlt, undefined);
  const chart = model.chartSpec({ chartType: "column", title: "차트", categories: ["가"], series: [{ name: "값", values: [1] }], alt: "\u0000월별 추이\u0007 " });
  assert.equal(chart.attrs["aria-label"], "월별 추이");
  assert.equal(chart.data.eoAlt, "월별 추이");

  const external = open.buildEditorNodes([{ type: "externalImage", target: "https://example.com/a.png", alt: "\u0000외부 그림\u0007 " }])[0];
  assert.match(external.attrs["aria-label"], /외부 그림$/);
  assert.equal(external.attrs["aria-label"].includes("\u0000"), false);
  assert.equal(external.data.eoExtImgAlt, "외부 그림");
  const image = open.buildEditorNodes([{ type: "image", format: "png", base64: "AAAA", alt: " \u0000사진\u0007 " }])[0];
  assert.equal(image.data.eoImageAlt, "사진");
  assert.equal(image.attrs.title, "사진");
  const blankImage = open.buildEditorNodes([{ type: "image", format: "png", base64: "AAAA", alt: " \u0000 " }])[0];
  assert.equal(blankImage.data.eoImageAlt, "");
});

test("snapshot restore rejects malformed accessibility attributes and removes empty ones", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-a11y-snapshot-attrs" });
  await flushAsyncTurns(10);
  const { document, host } = h;
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
  const holder = document.createElement("div");
  utils.restoreDomChildren(holder, [
    { t: "el", tag: "div", attrs: { role: "bogus", "aria-label": " \u0000 ", "aria-hidden": "maybe", tabindex: "abc" }, data: {}, style: {}, children: [] },
    { t: "el", tag: "div", attrs: { role: "button", "aria-label": "\u0000 확인\u0007 ", "aria-hidden": "true", tabindex: " 2 " }, data: {}, style: {}, children: [] },
  ], document);
  const [bad, good] = holder.children;
  for (const attr of ["role", "aria-label", "aria-hidden", "tabindex"]) assert.equal(bad.hasAttribute(attr), false, `malformed ${attr} is dropped`);
  assert.equal(good.getAttribute("role"), "button");
  assert.equal(good.getAttribute("aria-label"), "확인");
  assert.equal(good.getAttribute("aria-hidden"), "true");
  assert.equal(good.getAttribute("tabindex"), "2");

  const serialSource = document.createElement("div");
  const dirty = document.createElement("span");
  dirty.setAttribute("aria-label", " \u0000 ");
  dirty.setAttribute("role", "not-a-role");
  serialSource.appendChild(dirty);
  const [childSpec] = utils.serializeDomChildren(serialSource);
  assert.equal(childSpec.attrs["aria-label"], undefined);
  assert.equal(childSpec.attrs.role, undefined);
});
