import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

test("PD-538: solid-island lifecycle, idempotent update, signal bridge, CSP guard, and unmount cleanup", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd538-island" });
  await flushAsyncTurns(8);

  const island = h.host.__CONSORSOFFICE_SOLID_ISLAND__;
  assert.ok(island && island.isAvailable(), "reactive island adapter must be loaded");

  // Fail-closed validation on invalid inputs.
  assert.throws(() => island.mountIsland(null, { name: "bad" }, () => {}), TypeError);
  const hostBox = h.document.createElement("div");
  h.document.body.appendChild(hostBox);
  assert.throws(() => island.mountIsland(hostBox, { name: "bad" }, null), TypeError);

  // Inline style prop is rejected to preserve CSP compliance.
  assert.throws(
    () =>
      island.mountIsland(hostBox, { name: "csp-check", document: h.document }, ({ el }) => {
        el("div", { style: "color: red" });
      }),
    /CSP/
  );
  island.unmountIsland(hostBox);

  // Mount + idempotent update + signal bridge + deterministic node identity.
  let setupCalls = 0;
  let cleanupCalls = 0;
  let unsubCalls = 0;
  let externalListeners = [];
  let externalCount = 10;

  const ctrl1 = island.mountIsland(
    hostBox,
    { name: "pilot-widget", document: h.document, initialState: { label: "초기" } },
    ({ Solid, container, state, el, createShellSignalBridge }) => {
      setupCalls += 1;
      const ext = createShellSignalBridge(
        (notify) => {
          externalListeners.push(notify);
          return () => {
            unsubCalls += 1;
            externalListeners = externalListeners.filter((fn) => fn !== notify);
          };
        },
        () => externalCount
      );
      const span = el("span", { className: "pilot-label" });
      Solid.createEffect(() => {
        span.textContent = `${state().label}:${ext()}`;
      });
      container.appendChild(span);
      Solid.onCleanup(() => {
        cleanupCalls += 1;
      });
      return { span };
    }
  );

  assert.equal(setupCalls, 1);
  assert.equal(hostBox.dataset.eoSolidIsland, "pilot-widget");
  assert.equal(ctrl1.api.span.textContent, "초기:10");

  // Re-mounting with the same name updates in place without tearing down the root or DOM node.
  const ctrlSame = island.mountIsland(
    hostBox,
    { name: "pilot-widget", document: h.document, initialState: { label: "갱신" } },
    () => {
      setupCalls += 99;
    }
  );
  assert.equal(ctrlSame, ctrl1);
  assert.equal(setupCalls, 1, "idempotent mount must not re-run setup");
  assert.equal(ctrl1.api.span.textContent, "갱신:10");

  // External imperative shell update flows reactively through createShellSignalBridge.
  externalCount = 42;
  for (const fn of [...externalListeners]) fn();
  assert.equal(ctrl1.api.span.textContent, "갱신:42");

  // Mounting a different island name on the same container disposes the previous root first.
  const ctrl2 = island.mountIsland(
    hostBox,
    { name: "replacement-widget", document: h.document, initialState: { items: [] } },
    ({ Solid, container, state, el, bindList }) => {
      const disposedKeys = [];
      bindList(
        container,
        () => state().items,
        (item, index) => {
          const row = el("div", { className: "row", textContent: item.name });
          Solid.createEffect(() => {
            row.setAttribute("data-idx", String(index()));
          });
          Solid.onCleanup(() => disposedKeys.push(item.id));
          return row;
        },
        () => el("div", { className: "empty", textContent: "비어 있음" })
      );
      return { disposedKeys };
    }
  );

  assert.equal(cleanupCalls, 1, "previous island cleanup runs on replacement");
  assert.equal(unsubCalls, 1, "signal bridge unsubscribes on replacement");
  assert.equal(externalListeners.length, 0);
  assert.equal(hostBox.dataset.eoSolidIsland, "replacement-widget");
  assert.equal(hostBox.children.length, 1);
  assert.equal(hostBox.children[0].className, "empty");

  // bindList reuses surviving item DOM nodes across filtering and reordering.
  const a = { id: "a", name: "하나" };
  const b = { id: "b", name: "둘" };
  const c = { id: "c", name: "셋" };
  ctrl2.update({ items: [a, b, c] });
  assert.equal(hostBox.children.length, 3);
  const nodeA = hostBox.children[0];
  const nodeC = hostBox.children[2];
  assert.equal(nodeC.getAttribute("data-idx"), "2");

  // Filter & reorder [c, a]: nodeC and nodeA must be the exact same DOM elements, b disposed.
  ctrl2.update({ items: [c, a] });
  assert.equal(hostBox.children.length, 2);
  assert.equal(hostBox.children[0], nodeC, "nodeC must be reused in place");
  assert.equal(hostBox.children[1], nodeA, "nodeA must be reused in place");
  assert.equal(nodeC.getAttribute("data-idx"), "0");
  assert.equal(nodeA.getAttribute("data-idx"), "1");
  assert.deepEqual(ctrl2.api.disposedKeys, ["b"]);

  // Unmount cleans up DOM, dataset marker, and reactive root.
  assert.equal(island.unmountIsland(hostBox), true);
  assert.equal(ctrl2.isMounted(), false);
  assert.equal(hostBox.children.length, 0);
  assert.equal(hostBox.dataset.eoSolidIsland, undefined);
  assert.deepEqual(ctrl2.api.disposedKeys, ["b", "c", "a"]);

  // Post-unmount updates are no-ops.
  ctrl2.update({ items: [a] });
  assert.equal(hostBox.children.length, 0);
});

test("PD-538 regressions: emptyNode listener lifecycle, setup throw cleanup, CSP guards, array/primitive state", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd538-regressions" });
  await flushAsyncTurns(8);

  const island = h.host.__CONSORSOFFICE_SOLID_ISLAND__;
  const box = h.document.createElement("div");
  h.document.body.appendChild(box);

  // 1. Setup throw must dispose reactive root, unsubscribe signal bridge, clear DOM, and clear dataset marker.
  let leakedUnsub = 0;
  assert.throws(
    () =>
      island.mountIsland(box, { name: "throw-check", document: h.document }, ({ el, container, createShellSignalBridge }) => {
        createShellSignalBridge(
          () => () => {
            leakedUnsub += 1;
          },
          () => 1
        );
        container.appendChild(el("span", { textContent: "orphan" }));
        el("div", { STYLE: "color:red" });
      }),
    /CSP/
  );
  assert.equal(leakedUnsub, 1, "signal bridge must unsubscribe when setup throws");
  assert.equal(box.children.length, 0, "container must be emptied when setup throws");
  assert.equal(box.dataset.eoSolidIsland, undefined, "dataset marker must be cleared when setup throws");
  assert.equal(island.getMountedIsland(box), null);

  // 2. CSP guard rejects case-variant style, inline on* string attributes, HTML sinks, and bare 'on'.
  for (const badProps of [
    { STYLE: "color:red" },
    { onclick: "alert(1)" },
    { onClick: "alert(1)" },
    { on: () => {} },
    { innerHTML: "<b>x</b>" },
    { outerHTML: "<b>x</b>" },
    { srcdoc: "<script></script>" },
  ]) {
    assert.throws(
      () =>
        island.mountIsland(box, { name: "csp-prop", document: h.document }, ({ el }) => {
          el("div", badProps);
        }),
      /CSP/,
      `prop ${Object.keys(badProps)[0]} must be rejected by CSP guard`
    );
    assert.equal(box.dataset.eoSolidIsland, undefined);
  }

  // 3. HTML boolean attributes omit when false and set when true; ARIA keeps string values.
  const boolCtrl = island.mountIsland(box, { name: "bool-attrs", document: h.document }, ({ el, container }) => {
    const enabledBtn = el("button", { type: "button", disabled: false, "aria-selected": "false" });
    const disabledBtn = el("button", { type: "button", disabled: true, hidden: true });
    container.appendChild(enabledBtn);
    container.appendChild(disabledBtn);
    return { enabledBtn, disabledBtn };
  });
  assert.equal(boolCtrl.api.enabledBtn.getAttribute("disabled"), null, "disabled:false must not set disabled attribute");
  assert.equal(boolCtrl.api.enabledBtn.getAttribute("aria-selected"), "false");
  assert.equal(boolCtrl.api.disabledBtn.getAttribute("disabled"), "");
  assert.equal(boolCtrl.api.disabledBtn.getAttribute("hidden"), "");
  boolCtrl.unmount();

  // 4. bindList emptyNode event listeners survive [] -> [item] -> [] transitions and clean up on unmount.
  let emptyClicks = 0;
  const emptyCtrl = island.mountIsland(
    box,
    { name: "empty-lifecycle", document: h.document, initialState: { items: [] } },
    ({ container, state, el, bindList }) => {
      bindList(
        container,
        () => state().items,
        (item) => el("div", { className: "row", textContent: item.name }),
        () => el("button", { type: "button", className: "empty-cta", textContent: "새로 만들기", onClick: () => { emptyClicks += 1; } })
      );
    }
  );
  assert.equal(box.children.length, 1);
  const emptyBtn = box.children[0];
  emptyBtn.click();
  assert.equal(emptyClicks, 1);
  // Transition to non-empty, then back to empty.
  emptyCtrl.update({ items: [{ name: "항목" }] });
  assert.equal(box.children[0].className, "row");
  emptyCtrl.update({ items: [] });
  assert.equal(box.children[0], emptyBtn);
  emptyBtn.click();
  assert.equal(emptyClicks, 2, "emptyNode click listener must remain active after non-empty -> empty roundtrip");
  emptyCtrl.unmount();
  emptyBtn.click();
  assert.equal(emptyClicks, 2, "emptyNode click listener must be removed on island unmount");

  // 5. Array initialState/update preserves Array identity; primitive initialState updates on idempotent remount.
  const arrCtrl = island.mountIsland(box, { name: "arr-state", document: h.document, initialState: [1, 2] }, () => {});
  assert.equal(Array.isArray(arrCtrl.getState()), true, "array initialState must stay an Array");
  assert.deepEqual(arrCtrl.getState(), [1, 2]);
  arrCtrl.update([3, 4]);
  assert.equal(Array.isArray(arrCtrl.getState()), true, "array update must stay an Array");
  assert.deepEqual(arrCtrl.getState(), [3, 4]);
  arrCtrl.unmount();

  const numCtrl = island.mountIsland(box, { name: "num-state", document: h.document, initialState: 5 }, () => {});
  assert.equal(numCtrl.getState(), 5);
  island.mountIsland(box, { name: "num-state", document: h.document, initialState: 0 }, () => {});
  assert.equal(numCtrl.getState(), 0, "idempotent remount with primitive falsy initialState (0) must update state");
  numCtrl.unmount();
});

test("PD-538 regressions: palette pre-boot readiness queue, keydown module-switch refresh, and duplicate-key isolation", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd538-palette-edge" });
  await flushAsyncTurns(8);

  const doc = h.document;
  const modal = doc.getElementById("cmd-palette-modal");
  const input = doc.getElementById("cmd-search-input");
  const list = doc.getElementById("cmd-palette-list");
  const openBtn = doc.getElementById("btn-command-palette");

  // 1. Pre-boot race: opening palette before solid-boot.js finishes queues mount cleanly via onReady.
  const savedSolid = h.host.__CONSORSOFFICE_SOLID__;
  h.host.__CONSORSOFFICE_SOLID__ = null;
  h.host.__CONSORSOFFICE_SOLID_READY_CBS__ = [];
  assert.doesNotThrow(() => openBtn.click(), "opening palette before solid-boot resolves must not throw");
  assert.equal(modal.open, true);
  input.value = "저장";
  assert.doesNotThrow(() => input.dispatchEvent({ type: "input", target: input }));
  assert.equal(list.children.length, 0);

  // Simulate solid-boot.js finishing.
  h.host.__CONSORSOFFICE_SOLID__ = savedSolid;
  for (const fn of h.host.__CONSORSOFFICE_SOLID_READY_CBS__.splice(0)) fn(savedSolid);
  assert.equal(list.dataset.eoSolidIsland, "command-palette");
  assert.ok(list.children.length >= 1, "queued palette render must populate once Solid boots");
  assert.equal(list.children[0].querySelector(".cp-item-label")?.textContent, "저장");

  // 2. Module switch while palette stays open refreshes catalog on ArrowDown without typing.
  input.value = "";
  input.dispatchEvent({ type: "input", target: input });
  await h.host.__CONSORSOFFICE_ACTIVATE_MODULE__("HWP");
  await flushAsyncTurns(4);
  h.sandbox.dispatchWindowKeydown({ key: "ArrowDown" });
  const hwpTitles = [...list.querySelectorAll(".cp-item-label")].map((el) => el.textContent);
  assert.ok(hwpTitles.includes("되돌리기"), "keydown while open after module switch must refresh catalog to active module");
  modal.close();

  // 3. Duplicate module|id|title|shortcut keys keep distinct run closures.
  const ran = [];
  const prevExtra = h.host.__CONSORSOFFICE_EXTRA_PALETTE_ITEMS__;
  h.host.__CONSORSOFFICE_EXTRA_PALETTE_ITEMS__ = (mod, fmt, runNativeMenu) => [
    ...(prevExtra ? prevExtra(mod, fmt, runNativeMenu) : []),
    { id: "dup-cmd", module: mod, title: "중복키테스트", shortcut: "", searchKey: "중복키테스트", run: () => ran.push("first") },
    { id: "dup-cmd", module: mod, title: "중복키테스트", shortcut: "", searchKey: "중복키테스트", run: () => ran.push("second") },
  ];
  try {
    openBtn.click();
    input.value = "중복키테스트";
    input.dispatchEvent({ type: "input", target: input });
    const rows = [...list.querySelectorAll(".cp-item")];
    assert.equal(rows.length, 2);
    rows[0].click();
    openBtn.click();
    input.value = "중복키테스트";
    input.dispatchEvent({ type: "input", target: input });
    const rows2 = [...list.querySelectorAll(".cp-item")];
    rows2[1].click();
    assert.deepEqual(ran, ["first", "second"], "duplicate palette keys must not overwrite each other's run closure");
  } finally {
    h.host.__CONSORSOFFICE_EXTRA_PALETTE_ITEMS__ = prevExtra;
  }
});

test("PD-538: command palette pilot mounts reactively, reuses DOM nodes, and keeps editing cores isolated", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd538-palette" });
  await flushAsyncTurns(8);

  const doc = h.document;
  const modal = doc.getElementById("cmd-palette-modal");
  const input = doc.getElementById("cmd-search-input");
  const list = doc.getElementById("cmd-palette-list");
  const openBtn = doc.getElementById("btn-command-palette");

  // Lazy mount: list is not mounted before first palette open; editing cores never carry island markers.
  assert.equal(list.dataset.eoSolidIsland, undefined);
  for (const coreId of ["doc-editor", "sheet-grid", "slide-stage"]) {
    const core = doc.getElementById(coreId);
    if (core) assert.equal(core.dataset?.eoSolidIsland, undefined, `${coreId} must stay direct-control`);
  }

  // First open mounts the command-palette island.
  openBtn.click();
  assert.equal(modal.open, true);
  assert.equal(list.dataset.eoSolidIsland, "command-palette");
  const initialNodes = [...list.children];
  assert.ok(initialNodes.length >= 10, "command palette should list DOC commands");
  assert.equal(initialNodes[0].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), "cp-option-0");

  // Close and re-open in the same module: exact same <li> nodes are reused with zero recreation.
  modal.close();
  openBtn.click();
  const reopenedNodes = [...list.children];
  assert.equal(reopenedNodes.length, initialNodes.length);
  for (let i = 0; i < initialNodes.length; i += 1) {
    assert.equal(reopenedNodes[i], initialNodes[i], `re-open should reuse <li> #${i}`);
  }

  // Filter to "저장": surviving "저장" <li> node is reused directly.
  const saveNodeBefore = reopenedNodes.find((li) => li.querySelector(".cp-item-label")?.textContent === "저장");
  assert.ok(saveNodeBefore, "저장 item must exist");
  input.value = "저장";
  input.dispatchEvent({ type: "input", target: input });
  const filteredNodes = [...list.children];
  assert.ok(filteredNodes.length >= 1 && filteredNodes.length < initialNodes.length);
  assert.equal(filteredNodes[0], saveNodeBefore, "filtering must reuse surviving DOM node");
  assert.equal(filteredNodes[0].id, "cp-option-0");
  assert.equal(filteredNodes[0].getAttribute("aria-selected"), "true");

  // ArrowDown / ArrowUp updates selection in place without replacing nodes.
  if (filteredNodes.length >= 2) {
    h.sandbox.dispatchWindowKeydown({ key: "ArrowDown" });
    assert.equal(list.children[0], filteredNodes[0]);
    assert.equal(list.children[1], filteredNodes[1]);
    assert.equal(list.children[0].getAttribute("aria-selected"), "false");
    assert.equal(list.children[1].getAttribute("aria-selected"), "true");
    assert.equal(input.getAttribute("aria-activedescendant"), "cp-option-1");
    h.sandbox.dispatchWindowKeydown({ key: "ArrowUp" });
    assert.equal(list.children[0].getAttribute("aria-selected"), "true");
    assert.equal(input.getAttribute("aria-activedescendant"), "cp-option-0");
  }

  // Empty search result renders .cp-empty and removes aria-activedescendant.
  input.value = "존재하지않는명령어xyz";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].className, "cp-empty");
  assert.equal(list.children[0].textContent, "검색 결과 없음");
  assert.equal(input.getAttribute("aria-activedescendant"), null);

  // Clearing filter restores full list cleanly.
  input.value = "";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal(list.children.length, initialNodes.length);
  assert.equal(input.getAttribute("aria-activedescendant"), "cp-option-0");

  // Escape closes the modal.
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(modal.open, false);

  // Switching module to SHEET refreshes catalog items cleanly, including while modal stays open.
  await h.host.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(4);
  openBtn.click();
  const sheetLabels = [...list.querySelectorAll(".cp-item-label")].map((el) => el.textContent);
  assert.ok(sheetLabels.length >= 10, "SHEET palette should populate commands");
  assert.equal(list.dataset.eoSolidIsland, "command-palette");

  await h.host.__CONSORSOFFICE_ACTIVATE_MODULE__("HWP");
  await flushAsyncTurns(4);
  input.value = "되돌리기";
  input.dispatchEvent({ type: "input", target: input });
  const hwpLabels = [...list.querySelectorAll(".cp-item-label")].map((el) => el.textContent);
  assert.ok(hwpLabels.includes("되돌리기"), "switching module while palette stays open refreshes catalog");
  modal.close();
});

test("PD-538 boundary contract: every editing core stays direct-control and the palette keeps the PD-531 shell classes", async () => {
  const uiDir = fileURLToPath(new URL("../crates/consorsoffice-app/ui/", import.meta.url));
  const readUi = (name) => readText(`${uiDir}${name}`);

  // Source boundary: only the pilot mounts an island; every editing core script stays free of reactive runtime hooks.
  const islandUsers = [];
  for (const file of fs.readdirSync(uiDir).filter((name) => name.endsWith(".js"))) {
    if (file === "solid-island.js" || file === "solid-boot.js") continue;
    if (/__CONSORSOFFICE_SOLID|\.mountIsland\s*\(/.test(readUi(file))) islandUsers.push(file);
  }
  assert.deepEqual(islandUsers, ["app-palette.js"], "only the command palette may mount a shell island");

  // Script order: module boot, adapter, pilot before app.js.
  const html = readUi("index.html");
  const bootPos = html.indexOf('<script type="module" src="./solid-boot.js"></script>');
  const islandPos = html.indexOf('<script src="./solid-island.js"></script>');
  const palettePos = html.indexOf('<script src="./app-palette.js"></script>');
  const appPos = html.indexOf('<script src="./app.js"></script>');
  assert.ok(bootPos > 0 && islandPos > bootPos && palettePos > islandPos && appPos > palettePos, "solid scripts must load boot, adapter, palette before app.js");

  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd538-boundary" });
  await flushAsyncTurns(8);
  const doc = h.document;

  // All editing cores exist in the workspace DOM and never carry an island marker.
  const coreIds = ["doc-editor", "sheet-grid", "slide-stage-box", "pane-base", "pane-board", "pane-pdf", "pane-hwp"];
  const cores = coreIds.map((id) => {
    const core = doc.getElementById(id);
    assert.ok(core, `editing core #${id} must exist in the workspace DOM`);
    assert.equal(core.dataset?.eoSolidIsland, undefined, `#${id} must stay direct-control`);
    return core;
  });

  // Opening the palette is the only island mount; rendered nodes keep PD-531 shell classes and no inline styles.
  doc.getElementById("btn-command-palette").click();
  const list = doc.getElementById("cmd-palette-list");
  assert.equal(list.dataset.eoSolidIsland, "command-palette");
  const islands = doc.querySelectorAll("[data-eo-solid-island]");
  assert.equal(islands.length, 1, "only the command palette container may carry an island");
  assert.equal(islands[0], list);
  assert.ok(list.children.length >= 10);

  for (const row of list.children) {
    assert.ok(row.className === "cp-item" || row.className === "cp-item cp-item--selected", `unexpected palette row class: ${row.className}`);
    assert.equal(row.hasAttribute("style"), false, "palette rows must not carry inline styles");
    const labels = row.querySelectorAll(".cp-item-label");
    assert.equal(labels.length, 1, "palette row keeps the PD-531 .cp-item-label span");
    for (const child of [row, ...row.querySelectorAll("*")]) {
      assert.equal(child.hasAttribute("style"), false, "palette island must not write inline styles");
    }
  }
  const selectedRows = list.children.filter((row) => row.className === "cp-item cp-item--selected");
  assert.equal(selectedRows.length, 1, "exactly one palette row is selected");
  assert.equal(selectedRows[0].getAttribute("aria-selected"), "true");
  assert.ok(list.children.some((row) => row.querySelector(".cp-item-shortcut")), "palette rows keep the PD-531 .cp-item-shortcut span");

  for (const core of cores) {
    assert.equal(core.dataset?.eoSolidIsland, undefined, `#${core.id} must stay direct-control after mounting the palette`);
  }
  doc.getElementById("cmd-palette-modal").close();
});
