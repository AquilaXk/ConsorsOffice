import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function loadModules() {
  const env = {};
  for (const part of ["slide-fx.js", "slide-ext.js", "slide-group.js", "slide-show-anim.js"]) loadUiModule(UI(part), env);
  return env;
}

const el = (id, x, y, w = 100, h = 60, extra = {}) => ({ id, kind: "textbox", x, y, w, h, text: id, ...extra });

function makeShape(id, leftPx, topPx, w = 100, h = 50, extra = {}) {
  const fromCol = Math.floor(leftPx / 72), fromRow = Math.floor(topPx / 22);
  const toCol = Math.floor((leftPx + w) / 72), toRow = Math.floor((topPx + h) / 22);
  return {
    id, name: "도형 " + id, kind: "rect", text: id, fill: "#D9E1F2", stroke: "#4472C4", strokeWidthPt: 1.25,
    textColor: "#1F2937", fontSizePt: 11, bold: false, italic: false,
    anchor: {
      fromCol, fromRow, colOffEmu: Math.round((leftPx - fromCol * 72) * 9525), rowOffEmu: Math.round((topPx - fromRow * 22) * 9525),
      toCol, toRow, toColOffEmu: Math.round((leftPx + w - toCol * 72) * 9525), toRowOffEmu: Math.round((topPx + h - toRow * 22) * 9525),
      leftPx, topPx, widthPx: w, heightPx: h, editAs: "twoCell",
    },
    ...extra,
  };
}

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-shape-geometry" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  while (h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().length > 0) {
    h.host.__CONSORSOFFICE_SLIDE_CANVAS__.deleteElement(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements()[0].id);
  }
  return h;
}

test("slide groups reject dead or duplicate members and enforce the model limits", () => {
  const { __CONSORSOFFICE_SLIDE_GROUP__: g } = loadModules();
  const slide = { elements: [el("a", 0, 0), el("b", 100, 0), el("c", 200, 0)], groups: [] };
  assert.equal(g.group(slide, ["a", "ghost"]), null, "a dead id cannot enter a group");
  assert.equal(g.group(slide, ["a", "a"]), null, "duplicates leave fewer than two units");
  assert.equal(g.group(slide, "a,b"), null, "a non-array id list is refused");
  assert.equal(slide.groups.length, 0);

  const deep = { elements: Array.from({ length: 12 }, (_, i) => el("e" + i, i * 20, 0)), groups: [] };
  const chain = [];
  for (let i = 0; i < 9; i += 1) chain.push({ id: "g" + i, members: [i === 0 ? "e0" : "g" + (i - 1), "e" + (i + 1)] });
  deep.groups = chain;
  assert.equal(g.group(deep, ["g8", "e10"]), null, "adding a tenth nested group exceeds the nesting limit");
  assert.equal(g.group(deep, ["e10", "e11"]), "grp-10", "flat groups still work at the limit");

  const many = { elements: Array.from({ length: 130 }, (_, i) => el("m" + i, 0, 0)), groups: [] };
  for (let i = 0; i < 64; i += 1) assert.equal(g.group(many, ["m" + (i * 2), "m" + (i * 2 + 1)]), "grp-" + (i + 1));
  assert.equal(g.group(many, ["m128", "m129"]), null, "the group count limit is enforced");
});

test("slide transforms keep finite geometry and ignore a non-finite angle or center", () => {
  const { __CONSORSOFFICE_SLIDE_GROUP__: g } = loadModules();
  const a = el("a", 10, 20, 100, 40);
  g.transform([a], { angle: Number.NaN });
  assert.deepEqual([a.x, a.y, a.rot], [10, 20, undefined]);
  g.transformAbout(g.snapshot([a]), { x: Number.POSITIVE_INFINITY, y: 0 }, { angle: 90 });
  assert.deepEqual([a.x, a.y], [10, 20]);
  assert.equal(g.norm360(Number.NaN), 0);
  assert.equal(g.norm360(Number.POSITIVE_INFINITY), 0);
  const bounds = g.rotatedBounds(el("b", 0, 0, 100, 40, { rot: Number.NaN }));
  assert.ok(Number.isFinite(bounds.x) && Number.isFinite(bounds.w));
});

test("slide state drops duplicate group ids, shared members and colliding group ids", () => {
  const { __CONSORSOFFICE_SLIDE_EXT__: ext } = loadModules();
  const ids = new Set(["a", "b", "c"]);
  const pruned = ext.pruneRefs([
    { id: "g1", members: ["a", "b"] },
    { id: "g1", members: ["b", "c"] },
    { id: "g2", members: ["a", "c"] },
    { id: "a", members: ["b", "c"] },
  ], [{ target: "g1", class: "entrance", effect: "fade" }], ids);
  assert.equal(new Set(pruned.groups.map((g) => g.id)).size, pruned.groups.length, "group ids are unique");
  assert.ok(!pruned.groups.some((g) => ids.has(g.id)), "a group id cannot shadow an element id");
  const owners = pruned.groups.flatMap((g) => g.members).length;
  assert.equal(owners, new Set(pruned.groups.flatMap((g) => g.members)).size, "each member belongs to one group only");
  assert.ok(pruned.groups.every((g) => g.members.length >= 2));
});

test("slide clipboard cut prunes groups and animations and paste keeps a copied group tied", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const clipboard = h.host.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  const a = canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 120, h: 50, text: "A" });
  const b = canvas.addElement({ kind: "textbox", x: 200, y: 40, w: 120, h: 50, text: "B" });
  canvas.setSelectedIds([a.id, b.id]);
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("group");
  const slide = canvas.currentSlide();
  const groupId = slide.groups[0].id;
  slide.anims = [
    { target: a.id, class: "entrance", effect: "fade" },
    { target: groupId, class: "exit", effect: "fade" },
  ];
  canvas.selectElement(a.id);
  assert.equal(clipboard.cutSelected(), true);
  assert.equal(canvas.getElements().length, 0);
  assert.deepEqual(slide.groups, [], "cutting all group members leaves no dead group");
  assert.deepEqual(slide.anims, [], "animations of cut objects and their group are pruned");

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"), true);
  await flushAsyncTurns(8);
  assert.equal(canvas.getElements().length, 2);
  const restored = canvas.currentSlide();
  assert.equal(restored.groups.length, 1, "undo restores the group");

  canvas.selectElement(a.id);
  assert.equal(clipboard.copySelected(), true);
  assert.equal(clipboard.pasteClipboard(), true);
  await flushAsyncTurns(4);
  assert.equal(canvas.getElements().length, 4);
  assert.equal(restored.groups.length, 2, "pasting a copied group creates its own group");
  const newGroup = restored.groups.find((g) => g.id !== groupId);
  const pastedIds = canvas.getSelectedIds();
  assert.equal(newGroup.members.length, pastedIds.length);
  assert.ok(newGroup.members.every((id) => pastedIds.includes(id)), "the pasted group owns only the new copies");
  for (const g of restored.groups) {
    for (const m of g.members) assert.ok(canvas.getElements().some((e) => e.id === m) || restored.groups.some((x) => x.id === m));
  }
});

test("slide group align, z-order and arrow keys move the group as one unit", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const ctx = h.host.__CONSORSOFFICE_SLIDE_CONTEXT_MENU__;
  const a = canvas.addElement({ kind: "textbox", x: 100, y: 40, w: 80, h: 40, text: "A" });
  const b = canvas.addElement({ kind: "textbox", x: 200, y: 80, w: 80, h: 40, text: "B" });
  const c = canvas.addElement({ kind: "textbox", x: 320, y: 40, w: 80, h: 40, text: "C" });
  canvas.setSelectedIds([a.id, b.id]);
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("group");
  canvas.setSelectedIds([a.id, b.id, c.id]);
  assert.equal(ctx.alignElements("align-left"), true);
  assert.equal(canvas.getElements().find((e) => e.id === a.id).x, 100);
  assert.equal(canvas.getElements().find((e) => e.id === b.id).x, 200, "group members keep their relative position");
  assert.equal(canvas.getElements().find((e) => e.id === c.id).x, 100);

  canvas.setSelectedIds([a.id, b.id]);
  assert.equal(ctx.alignElements("distribute-h"), false, "a group counts as one unit for distribution");
  canvas.selectElement(a.id);
  assert.equal(canvas.bringToFront(), true);
  assert.deepEqual(canvas.getElements().map((e) => e.id), [c.id, a.id, b.id], "z-order moves the group block intact");

  const before = new Map(canvas.getElements().map((e) => [e.id, e.x]));
  const card = h.document.querySelector(`#slide-canvas-layer .slide-el[data-element-id="${a.id}"]`);
  card.focus();
  h.sandbox.dispatchWindowKeydown({ key: "ArrowRight", target: card });
  assert.equal(canvas.getElements().find((e) => e.id === a.id).x, before.get(a.id) + 2);
  assert.equal(canvas.getElements().find((e) => e.id === b.id).x, before.get(b.id) + 2, "arrow keys move the whole group");
});

test("slide hydrate drops duplicate element ids", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-shape-geometry-hydrate" });
  await flushAsyncTurns(8);
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const slides = codec.hydrateDecodedDeck({
    slides: [{ title: "t", elements: [
      { kind: "textbox", id: "el-1", x: 0, y: 0, w: 100, h: 40, text: "A" },
      { kind: "textbox", id: "el-1", x: 20, y: 0, w: 100, h: 40, text: "B" },
      { kind: "textbox", id: "el-2", x: 40, y: 0, w: 100, h: 40, text: "C" },
    ] }],
  }, () => ({}));
  assert.deepEqual(slides[0].elements.map((e) => e.id), ["el-1", "el-2"]);
});

test("sheet shape and arrangement JSON rejects hostile values and dead references", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-shape-geometry-sheet" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const objApi = h.host.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__;

  const wide = objApi.shapesFromJson([makeShape("s1", 0, 0, 8192, 50)]);
  assert.equal(wide[0].anchor.widthPx, 8192, "shape diameters up to the engine limit survive the layout");

  const badShapes = [
    [makeShape("s1", 0, 0), makeShape("s1", 100, 0)],
    [makeShape("s1", 0, 0, 100, 50, { kind: "malicious" })],
    [makeShape("s1", 0, 0, 100, 50, { rot: Number.NaN })],
    [makeShape("s1", 0, 0, 100, 50, { rot: 360 })],
    [makeShape("s1", 0, 0, 100, 50, { fill: "not-a-color" })],
    [makeShape("s1", 0, 0, 100, 50, { strokeWidthPt: 101 })],
    [makeShape("s1", 0, 0, 100, 50, { bold: "yes" })],
    [makeShape("s1", 0, 0, 100, 50, { anchor: { ...makeShape("s1", 0, 0).anchor, fromCol: Number.NaN } })],
  ];
  for (const shapes of badShapes) assert.throws(() => layout.setShapes("Sheet1", shapes));

  const badArranges = [
    { order: ["s1", "s1"] },
    { transforms: { s1: { rot: Number.NaN } } },
    { transforms: { s1: { rot: 360 } } },
    { transforms: { s1: { flipH: "yes" } } },
    { groups: [{ id: "g1", members: ["s1", "s1"] }] },
    { groups: [{ id: "g1", members: ["s1", "s2"] }, { id: "g2", members: ["s1", "s3"] }] },
    { groups: [{ id: "g1", members: ["s1", "s1"] }] },
  ];
  for (const arrange of badArranges) assert.throws(() => objApi.objectArrangeFromJson(arrange));

  layout.setShapes("Sheet1", [makeShape("s1", 40, 20), makeShape("s2", 200, 40)]);
  assert.throws(() => layout.setObjectArrange("Sheet1", { order: ["ghost"] }), /없는 개체/);
  assert.throws(() => layout.setObjectArrange("Sheet1", { groups: [{ id: "g1", members: ["s1", "ghost"] }] }), /없는 구성원/);
  assert.throws(() => layout.setShapes("Sheet1", [makeShape("s1", 40, 20, 100, 50, { groupId: "missing" })]), /없는 그룹/);
});

test("sheet grouping keeps shape group ids in sync when deletion dissolves a group", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-shape-geometry-delete" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const arr = h.host.__CONSORSOFFICE_SHEET_OBJECT_ARRANGE__;
  layout.setShapes("Sheet1", [makeShape("s1", 40, 20), makeShape("s2", 200, 20)]);
  await flushAsyncTurns(4);
  arr.setSelectedIds(["s1", "s2"]);
  assert.equal(await arr.actions["obj-group"](), true);
  assert.equal(layout.shapesOf("Sheet1").find((s) => s.id === "s1").groupId, layout.objectArrangeOf("Sheet1").groups[0].id);
  assert.equal(await h.host.__CONSORSOFFICE_SHEET_SHAPES__.deleteShapeById("s2"), true);
  assert.equal(layout.shapesOf("Sheet1").length, 1);
  assert.equal(layout.shapesOf("Sheet1")[0].groupId, undefined, "no shape keeps a dangling groupId");
  assert.equal((layout.objectArrangeOf("Sheet1")?.groups || []).length, 0);
});

test("sheet group move and distribution keep relative positions together", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-shape-geometry-move" });
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const arr = h.host.__CONSORSOFFICE_SHEET_OBJECT_ARRANGE__;
  layout.setShapes("Sheet1", [makeShape("s1", 0, 20, 60, 50), makeShape("s2", 20, 20, 60, 50)]);
  await flushAsyncTurns(4);
  arr.setSelectedIds(["s1", "s2"]);
  assert.equal(await arr.actions["obj-group"](), true);
  await arr.moveSelectedBy("Sheet1", -30, 0);
  const moved = layout.shapesOf("Sheet1");
  assert.deepEqual(moved.map((s) => s.anchor.leftPx), [0, 20], "the group clamps as a whole instead of collapsing");

  layout.setFloatingObjects("Sheet1", {
    shapes: [
      makeShape("a1", 0, 20, 60, 50), makeShape("a2", 20, 20, 60, 50),
      makeShape("b1", 220, 20, 40, 50), makeShape("b2", 300, 20, 40, 50),
    ],
    objectArrange: null,
  });
  await flushAsyncTurns(4);
  arr.setSelectedIds(["a1", "a2"]);
  assert.equal(await arr.actions["obj-group"](), true);
  arr.setSelectedIds(["a1", "a2", "b1", "b2"]);
  assert.equal(await arr.actions["obj-distribute-h"](), true);
  const after = layout.shapesOf("Sheet1");
  assert.equal(after.find((s) => s.id === "a1").anchor.leftPx, 0);
  assert.equal(after.find((s) => s.id === "a2").anchor.leftPx, 20, "the group stays 20px apart");
});

test("doc group operations preserve separate groups and selection-scoped regroup", async () => {
  const h = await createRunHarness([p("본문")]);
  const layer = h.host.__CONSORSOFFICE_DOC_OBJECT_LAYER__;
  const run = async (cmd) => {
    h.userClick(studioItem(h.document, cmd));
    await flushAsyncTurns(8);
  };
  const makeImg = (alt) => {
    const img = h.document.createElement("img");
    img.className = "doc-inline-image";
    img.setAttribute("alt", alt);
    h.editor.appendChild(img);
    return img;
  };
  const a = makeImg("A"), b = makeImg("B"), c = makeImg("C"), d = makeImg("D");
  layer.setMultiSelection([a, b], h.editor);
  await run("doc-obj-group");
  layer.setMultiSelection([c, d], h.editor);
  await run("doc-obj-group");
  const firstGid = a.dataset.eoObjGroup;
  assert.ok(firstGid && c.dataset.eoObjGroup && firstGid !== c.dataset.eoObjGroup);

  layer.setMultiSelection([a, c], h.editor);
  await run("doc-obj-ungroup");
  assert.equal(a.dataset.eoObjGroup, undefined);
  assert.equal(c.dataset.eoObjGroup, undefined);
  await run("doc-obj-regroup");
  assert.ok(a.dataset.eoObjGroup && a.dataset.eoObjGroup === b.dataset.eoObjGroup);
  assert.ok(c.dataset.eoObjGroup && c.dataset.eoObjGroup === d.dataset.eoObjGroup);
  assert.notEqual(a.dataset.eoObjGroup, c.dataset.eoObjGroup, "two dissolved groups come back separately");

  layer.setPrimarySelection(a);
  await run("doc-obj-ungroup");
  const existingGid = c.dataset.eoObjGroup;
  layer.setMultiSelection([c, d], h.editor);
  await run("doc-obj-regroup");
  assert.equal(a.dataset.eoObjGroup, undefined, "a selection unrelated to the dissolved group ties nothing");
  assert.equal(c.dataset.eoObjGroup, existingGid, "a group that exists is not tied again");
});

test("doc shape dialog rejects a non-finite or out-of-range geometry", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-shape-geometry-doc" });
  await flushAsyncTurns(10);
  const byId = (id) => h.document.getElementById(id);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:shape"), true);
  await flushAsyncTurns(5);
  byId("doc-shape-w").value = "Infinity";
  h.userClick(byId("btn-doc-shape-ok"));
  await flushAsyncTurns(4);
  assert.equal(h.document.querySelectorAll("#doc-editor figure.eo-doc-shape").length, 0, "infinite width is refused");
  assert.equal(byId("doc-shape-dialog").open, true);

  byId("doc-shape-w").value = "200";
  h.userClick(byId("btn-doc-shape-ok"));
  await flushAsyncTurns(4);
  assert.equal(h.document.querySelectorAll("#doc-editor figure.eo-doc-shape").length, 0, "width past the limit is refused");

  byId("doc-shape-w").value = "64";
  byId("doc-shape-h").value = "28";
  byId("doc-shape-fill").value = "not-a-color";
  h.userClick(byId("btn-doc-shape-ok"));
  await flushAsyncTurns(4);
  assert.equal(h.document.querySelectorAll("#doc-editor figure.eo-doc-shape").length, 0, "an invalid color is refused");

  byId("doc-shape-fill").value = "#dbeafe";
  h.userClick(byId("btn-doc-shape-ok"));
  await flushAsyncTurns(5);
  assert.equal(h.document.querySelectorAll("#doc-editor figure.eo-doc-shape").length, 1, "valid values insert the shape");
  assert.equal(byId("doc-shape-dialog").open, false);
});
