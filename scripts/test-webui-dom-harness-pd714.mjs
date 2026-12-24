import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, listWorkspaceScriptNames } from "./webui-dom-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_HTML = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/index.html"), "utf8");

function classicScriptNamesFromIndex() {
  const names = [];
  const tagRe = /<script\b([^>]*)>/gi;
  const srcRe = /\bsrc\s*=\s*"\.\/([^"]+)"/i;
  const moduleRe = /\btype\s*=\s*"module"/i;
  let match;
  while ((match = tagRe.exec(INDEX_HTML)) !== null) {
    const attrs = match[1];
    const src = srcRe.exec(attrs);
    if (!src || moduleRe.test(attrs)) continue;
    names.push(src[1]);
  }
  return names;
}

function documentSignature(node) {
  if (node.nodeType === 3) return ["#text", node.textContent];
  const attrs = [...node._attrs.entries()].map(([name, value]) =>
    name === "data-saved-at" ? [name, "<clock>"] : [name, value]
  );
  const children = node.childNodes.map(documentSignature);
  const content =
    node.tagName === "TEMPLATE" && node.content ? node.content.childNodes.map(documentSignature) : null;
  return [node.tagName, attrs, children, content];
}

test("PD-714: the harness runs every classic index.html script in page order, including slide pen and ribbon", async () => {
  const expected = classicScriptNamesFromIndex();
  assert.equal(new Set(expected).size, expected.length, "index.html lists each classic script once");
  assert.deepEqual(listWorkspaceScriptNames(), expected);
  assert.ok(expected.includes("slide-pen.js"), "slide-pen.js is parsed from index.html");
  assert.ok(expected.includes("slide-ribbon-identical.js"), "slide-ribbon-identical.js is parsed from index.html");
  assert.ok(!expected.includes("solid-boot.js"), "the module script is left to the ESM runtime");
  assert.ok(expected.indexOf("slide-pen.js") < expected.indexOf("ribbon-chrome.js"));
  assert.ok(expected.indexOf("slide-ribbon-identical.js") < expected.indexOf("ribbon-chrome.js"));

  const h = await createWorkspaceHarness();
  assert.equal(typeof h.host.__CONSORSOFFICE_SLIDE_PEN__, "object", "slide-pen.js executed");
  assert.equal(typeof h.host.__CONSORSOFFICE_SLIDE_IDENTICAL__, "object", "slide-ribbon-identical.js executed");
  assert.equal(typeof h.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__, "function", "test support loaded after sheet-utils");
  assert.equal(typeof h.host.__CONSORSOFFICE_SOLID__?.createSignal, "function", "Solid runtime is available");
});

test("PD-714: a cloned initial DOM matches a freshly parsed DOM and keeps its own nodes", async () => {
  const parsedFirst = await createWorkspaceHarness();
  const cloned = await createWorkspaceHarness();
  const parsedAgain = await createWorkspaceHarness({ transformHtml: (html) => html });

  const baseline = documentSignature(parsedAgain.document.documentElement);
  assert.deepEqual(documentSignature(parsedFirst.document.documentElement), baseline);
  assert.deepEqual(documentSignature(cloned.document.documentElement), baseline);

  const clonedApp = cloned.document.getElementById("app");
  const parsedApp = parsedAgain.document.getElementById("app");
  assert.ok(clonedApp && parsedApp, "id lookups work in both trees");
  assert.notEqual(clonedApp, parsedApp, "cloned tree does not share nodes with another tree");
  assert.notEqual(cloned.document.body, parsedAgain.document.body);

  const clonedStatus = cloned.document.getElementById("status-command-feedback");
  const parsedStatus = parsedAgain.document.getElementById("status-command-feedback");
  clonedStatus.textContent = "clone-only";
  assert.notEqual(parsedStatus.textContent, "clone-only");
  assert.equal(cloned.document.querySelector("#pane-sheet") !== null, parsedAgain.document.querySelector("#pane-sheet") !== null);
});
