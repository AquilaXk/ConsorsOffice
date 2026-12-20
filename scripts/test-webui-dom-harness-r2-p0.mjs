import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

test("R2-P0-05: ByIdCache handles O(1) misses, detached nodes, id renames, innerHTML, and duplicate IDs in tree order", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=DOC&win=w-harness-byid" });
  const editor = document.getElementById("doc-editor");

  // 1. Missing IDs must return null without walking documentElement.querySelector.
  let docQsCalls = 0;
  const origDocQs = document.documentElement.querySelector.bind(document.documentElement);
  document.documentElement.querySelector = function (...args) {
    docQsCalls += 1;
    return origDocQs(...args);
  };
  for (let i = 0; i < 50; i += 1) {
    assert.equal(document.getElementById("missing-id-" + i), null);
  }
  assert.equal(docQsCalls, 0, "missing getElementById must not fall back to documentElement.querySelector");

  // 2. Detached elements with an id are NOT returned until connected.
  const detached = document.createElement("div");
  detached.id = "r2-detached-box";
  const child = document.createElement("span");
  child.setAttribute("id", "r2-detached-child");
  detached.appendChild(child);
  assert.equal(document.getElementById("r2-detached-box"), null);
  assert.equal(document.getElementById("r2-detached-child"), null);

  // Connecting registers the entire subtree; detaching removes it.
  editor.appendChild(detached);
  assert.equal(document.getElementById("r2-detached-box"), detached);
  assert.equal(document.getElementById("r2-detached-child"), child);

  // Renaming id while connected updates cache immediately.
  child.setAttribute("id", "r2-renamed-child");
  assert.equal(document.getElementById("r2-detached-child"), null);
  assert.equal(document.getElementById("r2-renamed-child"), child);
  child.removeAttribute("id");
  assert.equal(document.getElementById("r2-renamed-child"), null);

  detached.remove();
  assert.equal(document.getElementById("r2-detached-box"), null);

  // 3. innerHTML parses and indexes connected descendants, and clears old ones.
  const hostBox = document.createElement("div");
  editor.appendChild(hostBox);
  hostBox.innerHTML = '<p id="r2-inner-a"><span id="r2-inner-b">ok</span></p>';
  assert.equal(document.getElementById("r2-inner-a")?.tagName, "P");
  assert.equal(document.getElementById("r2-inner-b")?.tagName, "SPAN");
  hostBox.innerHTML = "";
  assert.equal(document.getElementById("r2-inner-a"), null);
  assert.equal(document.getElementById("r2-inner-b"), null);

  // 4. Duplicate IDs always return the first connected element in tree order.
  const dupA = document.createElement("div");
  dupA.id = "r2-dup";
  const dupB = document.createElement("div");
  dupB.id = "r2-dup";
  const dupC = document.createElement("div");
  dupC.id = "r2-dup";
  hostBox.appendChild(dupA);
  hostBox.appendChild(dupB);
  assert.equal(document.getElementById("r2-dup"), dupA, "first duplicate in document order");

  hostBox.insertBefore(dupC, dupA);
  assert.equal(document.getElementById("r2-dup"), dupC, "inserting duplicate earlier updates first in tree order");

  dupC.remove();
  assert.equal(document.getElementById("r2-dup"), dupA);
  dupA.remove();
  assert.equal(document.getElementById("r2-dup"), dupB);
  dupB.remove();
  assert.equal(document.getElementById("r2-dup"), null);
});

test("R2-P0-05: subtree _subEpoch and attribute-presence epochs avoid unrelated cache invalidation", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=DOC&win=w-harness-epochs" });
  const editor = document.getElementById("doc-editor");
  const insp = document.getElementById("pages-inspector");

  // Warm query caches on documentElement and sibling subtree.
  const initialIcons = document.querySelectorAll("[data-icon]");
  const initialInspButtons = insp.querySelectorAll("button");
  assert.ok(initialIcons.length > 0);
  assert.ok(initialInspButtons.length > 0);

  let collectDoc = 0;
  const origDocCollect = document.documentElement._collectMatches.bind(document.documentElement);
  document.documentElement._collectMatches = function (...args) {
    collectDoc += 1;
    return origDocCollect(...args);
  };
  let collectInsp = 0;
  const origInspCollect = insp._collectMatches.bind(insp);
  insp._collectMatches = function (...args) {
    collectInsp += 1;
    return origInspCollect(...args);
  };

  // Appending plain <p> into #doc-editor must NOT invalidate [data-icon] or #pages-inspector queries.
  for (let i = 0; i < 10; i += 1) {
    const p = document.createElement("p");
    p.textContent = "text " + i;
    editor.appendChild(p);
    assert.equal(document.querySelectorAll("[data-icon]").length, initialIcons.length);
    assert.equal(insp.querySelectorAll("button").length, initialInspButtons.length);
  }
  assert.equal(collectDoc, 0, "plain paragraph append must not invalidate [data-icon] query cache");
  assert.equal(collectInsp, 0, "mutating #doc-editor must not invalidate sibling #pages-inspector query cache");

  // Appending an element WITH data-icon MUST invalidate [data-icon] immediately.
  const iconHolder = document.createElement("span");
  iconHolder.dataset.icon = "check";
  editor.appendChild(iconHolder);
  assert.equal(document.querySelectorAll("[data-icon]").length, initialIcons.length + 1);
  assert.equal(collectDoc, 1, "adding [data-icon] element invalidates [data-icon] cache");

  // Removing it MUST invalidate again.
  iconHolder.remove();
  assert.equal(document.querySelectorAll("[data-icon]").length, initialIcons.length);
  assert.equal(collectDoc, 2, "removing [data-icon] element invalidates [data-icon] cache");

  // Adding data-icon attribute in-place to an already connected element MUST invalidate.
  const plain = document.createElement("span");
  editor.appendChild(plain);
  assert.equal(collectDoc, 2);
  plain.setAttribute("data-icon", "check");
  assert.equal(document.querySelectorAll("[data-icon]").length, initialIcons.length + 1);
  assert.equal(collectDoc, 3, "setting data-icon in-place invalidates [data-icon] cache");
});
