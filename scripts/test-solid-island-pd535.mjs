import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

test("PD-535: solid-island lifecycle, idempotent update, signal bridge, CSP guard, and unmount cleanup", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd535-island" });
  await flushAsyncTurns(8);

  const island = h.host.__EASYOFFICE_SOLID_ISLAND__;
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

test("PD-535: command palette pilot mounts reactively, reuses DOM nodes, and keeps editing cores isolated", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd535-palette" });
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
  await h.host.__EASYOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(4);
  openBtn.click();
  const sheetLabels = [...list.querySelectorAll(".cp-item-label")].map((el) => el.textContent);
  assert.ok(sheetLabels.length >= 10, "SHEET palette should populate commands");
  assert.equal(list.dataset.eoSolidIsland, "command-palette");

  await h.host.__EASYOFFICE_ACTIVATE_MODULE__("HWP");
  await flushAsyncTurns(4);
  input.value = "되돌리기";
  input.dispatchEvent({ type: "input", target: input });
  const hwpLabels = [...list.querySelectorAll(".cp-item-label")].map((el) => el.textContent);
  assert.ok(hwpLabels.includes("되돌리기"), "switching module while palette stays open refreshes catalog");
  modal.close();
});
