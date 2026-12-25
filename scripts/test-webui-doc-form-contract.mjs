import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness } from "./test-support/doc-run-harness.mjs";

// Form control contract: edit/toggle state, dialog edit/delete with undo/redo, and fail-closed validation of
// corrupted control values in both the open/save spec helpers and the editor DOM.

const byId = (h, id) => h.document.getElementById(id);
const api = (h) => h.host.__CONSORSOFFICE_DOC_FORM_CONTROLS__;
const blocksOf = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const formRuns = (h) => blocksOf(h).flatMap((b) => b.runs || []).filter((r) => r.formControl);
const run = async (h, cmd, turns = 8) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(turns);
};
const openDialog = async (h) => {
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-form-control"), true);
  await flushAsyncTurns(5);
};
const doubleClick = async (h, el) => {
  el.dispatchEvent({ type: "dblclick", target: el, bubbles: true });
  await flushAsyncTurns(5);
};

test("form controls toggle, cycle, edit with preserved text default, delete, and undo/redo", async () => {
  const h = await createRunHarness([]);
  const doc = h.document;

  // Insert a checkbox and a dropdown through the dialog.
  await openDialog(h);
  byId(h, "doc-form-name").value = "Agree";
  byId(h, "doc-form-label").value = "동의";
  byId(h, "doc-form-checked").checked = false;
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  let cb = h.editor.querySelector('.eo-form-ctrl[data-eo-form="checkbox"]');
  assert.ok(cb);
  assert.equal(cb.dataset.eoFormChecked, "false");

  h.userClick(cb);
  await flushAsyncTurns(5);
  cb = h.editor.querySelector('.eo-form-ctrl[data-eo-form="checkbox"]');
  assert.equal(cb.dataset.eoFormChecked, "true");
  await run(h, "studio-undo");
  cb = h.editor.querySelector('.eo-form-ctrl[data-eo-form="checkbox"]');
  assert.equal(cb.dataset.eoFormChecked, "false", "undo returns the checkbox state");
  await run(h, "studio-redo");
  cb = h.editor.querySelector('.eo-form-ctrl[data-eo-form="checkbox"]');
  assert.equal(cb.dataset.eoFormChecked, "true", "redo reapplies the checkbox state");

  await openDialog(h);
  byId(h, "doc-form-tab-dropdown").click();
  await flushAsyncTurns(2);
  byId(h, "doc-form-name").value = "Pick";
  byId(h, "doc-form-options").value = "A, B, C";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  let dd = h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.ok(dd);
  assert.equal(dd.dataset.eoFormSelected, "0");
  h.userClick(dd);
  assert.equal(dd.dataset.eoFormSelected, "1");
  h.userClick(dd);
  assert.equal(dd.dataset.eoFormSelected, "2");
  h.userClick(dd);
  assert.equal(dd.dataset.eoFormSelected, "0", "the dropdown cycles back to the first item");

  // Edit the dropdown in place, then delete it as one undo step.
  await doubleClick(h, dd);
  assert.equal(byId(h, "doc-form-dialog").open, true);
  assert.equal(byId(h, "btn-doc-form-delete").hidden, false);
  byId(h, "doc-form-name").value = "Pick2";
  byId(h, "doc-form-options").value = "X, Y";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  dd = h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.equal(dd.dataset.eoFormName, "Pick2");
  assert.equal(dd.dataset.eoFormSelected, "0");
  assert.equal(dd.textContent, "X");

  await doubleClick(h, dd);
  h.userClick(byId(h, "btn-doc-form-delete"));
  await flushAsyncTurns(5);
  assert.equal(h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]'), null);
  await run(h, "studio-undo");
  dd = h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.ok(dd, "undo restores the deleted form control");
  assert.equal(dd.dataset.eoFormName, "Pick2");
  await run(h, "studio-redo");
  assert.equal(h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]'), null, "redo deletes it again");

  // A text control keeps its default text separate from the edited value.
  const p = doc.createElement("p");
  const textSpan = doc.createElement("span");
  assert.equal(api(h).applyControlToElement(textSpan, { kind: "text", name: "Name", value: "홍길동", defaultText: "성명" }), true);
  p.appendChild(textSpan);
  h.editor.appendChild(p);
  await doubleClick(h, textSpan);
  assert.equal(byId(h, "doc-form-default").value, "홍길동");
  byId(h, "doc-form-default").value = "김철수";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  let textRun = formRuns(h).find((r) => r.formControl.kind === "text");
  assert.deepEqual(textRun.formControl, { kind: "text", name: "Name", value: "김철수", defaultText: "성명" });
  await run(h, "studio-undo");
  textRun = formRuns(h).find((r) => r.formControl.kind === "text");
  assert.deepEqual(textRun.formControl, { kind: "text", name: "Name", value: "홍길동", defaultText: "성명" });
});

test("form control spec and DOM reads reject corrupted values fail-closed", async () => {
  const h = await createRunHarness([]);
  const doc = h.document;
  const controls = api(h);

  assert.equal(controls.formControlSpec({ formControl: { kind: "script", name: "X" } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "checkbox", name: "Ok", checked: "true", label: "L" } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "checkbox", name: "bad\u0000name", checked: false, label: "L" } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: [], selected: 0 } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["A", "B"], selected: 2 } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["A", "B"], selected: Number.NaN } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["A", "B"], selected: Number.POSITIVE_INFINITY } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["A", "A"], selected: 0 } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["", "A"], selected: 0 } }), null);
  const tooMany = Array.from({ length: 65 }, (_, i) => "항목" + i);
  assert.equal(controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: tooMany, selected: 0 } }), null);
  const longName = "가".repeat(400);
  assert.equal(controls.formControlSpec({ formControl: { kind: "text", name: longName, value: "v", defaultText: "d" } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "text", name: "N", value: "bad\u0007", defaultText: "d" } }), null);
  assert.equal(controls.formControlSpec({ formControl: { kind: "text", name: "N", value: "v", defaultText: 7 } }), null);

  const good = controls.formControlSpec({ formControl: { kind: "dropdown", name: "D", options: ["A", "B"], selected: 1 } });
  assert.equal(good.data.eoFormOptions, "A\u001fB");
  assert.equal(good.data.eoFormSelected, "1");

  const el = doc.createElement("span");
  assert.equal(controls.applyControlToElement(el, { kind: "checkbox", name: "Agree", checked: false, label: "동의" }), true);
  assert.equal(controls.applyControlToElement(el, { kind: "dropdown", name: "D", options: ["A"], selected: 4 }), false);
  assert.equal(el.dataset.eoForm, "checkbox", "a rejected update leaves the element untouched");
  assert.equal(el.dataset.eoFormChecked, "false");

  const malformed = [
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "dropdown";
      n.dataset.eoFormOptions = "A\u001fB";
      n.dataset.eoFormSelected = "9";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "dropdown";
      n.dataset.eoFormOptions = "A\u001fB";
      n.dataset.eoFormSelected = "NaN";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "dropdown";
      n.dataset.eoFormOptions = "";
      n.dataset.eoFormSelected = "0";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "dropdown";
      n.dataset.eoFormOptions = "A\u001f\u001fB";
      n.dataset.eoFormSelected = "0";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "checkbox";
      n.dataset.eoFormChecked = "yes";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "text";
      n.dataset.eoFormDefault = "d";
      n.textContent = "bad\u0000";
      return n;
    },
    () => {
      const n = doc.createElement("span");
      n.dataset.eoForm = "checkbox";
      n.dataset.eoFormName = "가".repeat(400);
      return n;
    },
  ];
  for (const make of malformed) {
    const node = make();
    assert.equal(controls.readControlFromNode(node), null);
    assert.equal(controls.formControlRun(node), null);
  }

  // The dialog refuses duplicate/too many list items and leaves the document unchanged.
  await openDialog(h);
  byId(h, "doc-form-tab-dropdown").click();
  await flushAsyncTurns(2);
  byId(h, "doc-form-options").value = "A, A";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-form-dialog").open, true);
  assert.equal(h.editor.querySelector(".eo-form-ctrl"), null);
  byId(h, "doc-form-options").value = tooMany.join(", ");
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-form-dialog").open, true);
  assert.equal(h.editor.querySelector(".eo-form-ctrl"), null);
  byId(h, "doc-form-options").value = "A, B";
  h.userClick(byId(h, "btn-doc-form-ok"));
  await flushAsyncTurns(5);
  const dd = h.editor.querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.ok(dd);
  assert.equal(dd.dataset.eoFormSelected, "0");
});
