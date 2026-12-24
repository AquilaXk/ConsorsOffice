import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// PD-098: the component contract of custom-select.js (combo boxes): render, open/close, keyboard, disabled and value sync.
// The gallery and dialog tests use the same widget; this test pins its own states on one select.

const MARKUP = `<form id="combo-fixture">
  <label class="dialog-label" for="combo-fixture-select">글꼴</label>
  <select id="combo-fixture-select" class="dialog-select">
    <optgroup label="기본">
      <option value="malgun" selected>맑은 고딕</option>
      <option value="gulim" disabled>굴림</option>
    </optgroup>
    <optgroup label="기타">
      <option value="batang">바탕</option>
    </optgroup>
  </select>
</form>`;

async function fixture() {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-custom-select" });
  await flushAsyncTurns(10);
  h.document.getElementById("doc-editor").innerHTML = MARKUP;
  const select = h.document.querySelector("#combo-fixture-select");
  h.host.__CONSORSOFFICE_CUSTOM_SELECT__.enhanceCustomSelects(h.document);
  const root = select.parentElement;
  const trigger = root.querySelector(".custom-select-trigger");
  const menu = root.querySelector(".custom-select-menu");
  const changes = [];
  select.addEventListener("change", () => changes.push(select.value));
  const down = (el, key) => el.dispatchEvent({ type: "keydown", key, target: el });
  const press = (el) => el.dispatchEvent({ type: "mousedown", target: el });
  return { h, select, root, trigger, menu, changes, down, press };
}

test("a combo renders the trigger, value, sizer, listbox, groups and selected option and hides the native select", async () => {
  const { root, trigger, menu, select } = await fixture();
  assert.equal(root.classList.contains("custom-select"), true);
  assert.equal(root.classList.contains("dialog-select"), true);
  assert.equal(root.tabIndex, -1);
  assert.equal(select.classList.contains("native-select-hidden"), true);
  assert.equal(select.getAttribute("aria-hidden"), "true");
  assert.equal(select.tabIndex, -1);
  assert.equal(trigger.getAttribute("aria-haspopup"), "listbox");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(trigger.getAttribute("aria-label"), "글꼴: 맑은 고딕");
  assert.equal(root.querySelector(".custom-select-value").textContent, "맑은 고딕");
  assert.equal(root.querySelector(".custom-select-arrow").getAttribute("aria-hidden"), "true");
  assert.deepEqual(
    [...root.querySelectorAll(".custom-select-sizer > span")].map((span) => span.textContent),
    ["맑은 고딕", "굴림", "바탕"],
    "the sizer spans every choice so the width fits the longest one",
  );
  assert.equal(menu.getAttribute("role"), "listbox");
  assert.deepEqual([...menu.querySelectorAll(".custom-select-group")].map((node) => node.textContent), ["기본", "기타"]);
  const rows = [...menu.querySelectorAll(".custom-select-option")];
  assert.deepEqual(rows.map((row) => row.textContent), ["맑은 고딕", "굴림", "바탕"]);
  assert.ok(rows.every((row) => row.getAttribute("role") === "option"));
  assert.equal(rows[1].disabled, true, "a disabled option stays disabled");
  assert.equal(rows[0].getAttribute("aria-selected"), "true");
  assert.equal(rows[0].classList.contains("selected"), true);
  assert.equal(rows[2].getAttribute("aria-selected"), "false");
});

test("the trigger toggles the menu; picking an option commits the value, fires change, closes and returns focus", async () => {
  const { h, root, trigger, menu, select, changes, press } = await fixture();
  press(trigger);
  assert.equal(root.classList.contains("open"), true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  press(trigger);
  assert.equal(root.classList.contains("open"), false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");

  press(trigger);
  const rows = [...menu.querySelectorAll(".custom-select-option")];
  press(rows[1]);
  assert.equal(select.value, "malgun", "a disabled option is not committed");
  assert.deepEqual(changes, []);
  press(rows[2]);
  assert.equal(select.value, "batang");
  assert.deepEqual(changes, ["batang"]);
  assert.equal(root.classList.contains("open"), false);
  assert.equal(root.querySelector(".custom-select-value").textContent, "바탕");
  assert.equal(trigger.getAttribute("aria-label"), "글꼴: 바탕");
  assert.equal(rows[2].getAttribute("aria-selected"), "true");
  assert.equal(rows[0].getAttribute("aria-selected"), "false");
  assert.equal(h.document.activeElement, trigger, "choosing an option returns focus to the trigger");
});

test("keyboard: Enter/Space toggle, arrows step over disabled options, Home/End jump and Escape closes back to the trigger", async () => {
  const { h, root, trigger, menu, select, changes, down, press } = await fixture();
  trigger.focus();
  down(trigger, "Enter");
  assert.equal(root.classList.contains("open"), true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  down(trigger, " ");
  assert.equal(root.classList.contains("open"), false);

  press(trigger);
  down(trigger, "ArrowDown");
  assert.equal(select.value, "batang", "ArrowDown skips the disabled 굴림 option");
  assert.deepEqual(changes, ["batang"]);
  down(trigger, "ArrowDown");
  assert.equal(select.value, "malgun", "ArrowDown wraps to the first option");
  down(trigger, "ArrowUp");
  assert.equal(select.value, "batang");
  down(trigger, "Home");
  assert.equal(select.value, "malgun");
  down(trigger, "End");
  assert.equal(select.value, "batang");
  assert.equal(h.document.activeElement, menu.querySelector('[data-value="batang"]'), "the open menu focuses the selected row");

  down(trigger, "Escape");
  assert.equal(root.classList.contains("open"), false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(h.document.activeElement, trigger, "Escape returns focus to the trigger");
});

test("a disabled combo mirrors its disabled state and ignores trigger and keyboard input", async () => {
  const { h, root, trigger, select, down, press } = await fixture();
  select.disabled = true;
  h.host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect(select);
  assert.equal(root.classList.contains("disabled"), true);
  assert.equal(trigger.disabled, true);
  press(trigger);
  down(trigger, "Enter");
  down(trigger, "ArrowDown");
  assert.equal(root.classList.contains("open"), false);
  assert.equal(select.value, "malgun");
  select.disabled = false;
  h.host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect(select);
  assert.equal(root.classList.contains("disabled"), false);
  assert.equal(trigger.disabled, false);
  press(trigger);
  assert.equal(root.classList.contains("open"), true);
});

test("direct value assignments refresh the label and selected row, and an outside press closes the menu", async () => {
  const { h, root, trigger, menu, select, press } = await fixture();
  select.value = "batang";
  assert.equal(root.querySelector(".custom-select-value").textContent, "바탕");
  assert.equal(trigger.getAttribute("aria-label"), "글꼴: 바탕");
  assert.equal(menu.querySelector('[data-value="batang"]').getAttribute("aria-selected"), "true");
  assert.equal(menu.querySelector('[data-value="malgun"]').getAttribute("aria-selected"), "false");

  press(trigger);
  assert.equal(root.classList.contains("open"), true);
  h.document.dispatchEvent({ type: "mousedown", target: h.document.getElementById("doc-editor") });
  assert.equal(root.classList.contains("open"), false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
});
