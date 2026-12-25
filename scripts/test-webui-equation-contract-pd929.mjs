import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { clipboard, openPasteEditor } from "./test-support/paste-harness.mjs";

// PD-929: equation object contract of DOC/SHEET/SLIDE/HWP. Corrupt OMML/MathML/LaTeX and out-of-range
// values fail closed; cancelled dialogs and switched sheets/slides/modules cannot leak a stale sink;
// fallback pictures restore only from the deck image table.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const FRACTION = "<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>";
const SIMPLE = "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>";
const byId = (h, id) => h.document.getElementById(id);

const channels = [];
class QuietChannel {
  constructor() {
    const channel = new MessageChannel();
    channels.push(channel);
    return channel;
  }
}
after(() => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
});

function stubMathFrame(h, mathmlOf = () => FRACTION) {
  h.host.MessageChannel = QuietChannel;
  const page = { value: "", handshakes: 0, focused: 0 };
  page.attach = () => {
    const frame = byId(h, "doc-math-frame");
    Object.defineProperty(frame, "contentWindow", {
      value: {
        postMessage(message, target, ports) {
          page.handshakes += 1;
          const port = ports[0];
          port.onmessage = (ev) => {
            const data = ev.data;
            if (data.type === "set") page.value = data.latex;
            else if (data.type === "focus") page.focused += 1;
            else if (data.type === "get") port.postMessage({ type: "value", id: data.id, latex: page.value, mathml: mathmlOf(page.value) });
          };
          port.postMessage({ type: "ready" });
        },
      },
    });
    frame.dispatchEvent({ type: "load" });
  };
  return page;
}

async function openStubPage(h, mathmlOf, open) {
  const page = stubMathFrame(h, mathmlOf);
  const opening = open();
  await flushAsyncTurns(4);
  if (byId(h, "doc-math-frame") && page.handshakes === 0) page.attach();
  await opening;
  await flushAsyncTurns(8);
  return page;
}

test("OMML bounds require one matched root and reject corrupt markup and control characters", () => {
  const env = {};
  loadUiModule(UI("doc-word-math.js"), env);
  loadUiModule(UI("doc-math-convert.js"), env);
  const conv = env.__CONSORSOFFICE_DOC_MATH_CONVERT__;
  const word = env.__CONSORSOFFICE_DOC_WORD_MATH__;
  assert.equal(conv.withinBounds(FRACTION), true);
  assert.equal(conv.withinBounds('<m:oMath><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg></m:deg><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>'), true);
  for (const bad of [
    "",
    "<m:oMath",
    "<m:oMath><m:r></m:f></m:oMath>",
    "<m:oMath><m:r><m:t></m:r></m:t></m:oMath>",
    "<m:oMath/><m:oMath/>",
    "<m:oMath><x:evil/></m:oMath>",
    "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><script>alert(1)</script>",
    "<m:oMathX><m:r><m:t>x</m:t></m:r></m:oMathX>",
    "x<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>",
    "<m:oMath><m:r><m:t>x\u0001y</m:t></m:r></m:oMath>",
    '<m:oMath><m:r foo="1"><m:t>x</m:t></m:r></m:oMath>',
    "<m:oMath><m:r><m:t>x</m:t></m:r>",
    "<m:oMath>" + "a".repeat(33000) + "</m:oMath>",
    "<m:oMath>" + "<m:e>".repeat(30) + "</m:e>".repeat(30) + "</m:oMath>",
  ]) {
    assert.equal(conv.withinBounds(bad), false, bad.slice(0, 60));
  }
  assert.equal(conv.withinBounds(null), false);
  assert.equal(conv.withinBounds(5), false);

  for (const [ml, latex] of [
    ["<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math>", "\\frac{a}{b}"],
    ["<math><msqrt><mi>x</mi></msqrt></math>", "\\sqrt{x}"],
    ["<math><mroot><mi>x</mi><mn>3</mn></mroot></math>", "\\sqrt[3]{x}"],
    ["<math><msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup></math>", "{x}_{i}^{2}"],
  ]) {
    const made = conv.mathmlToOmml(ml);
    assert.ok(made, ml);
    assert.equal(conv.ommlToLatex(made.omml), latex);
  }
  const matrix = conv.mathmlToOmml("<math><mrow><mo>(</mo><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable><mo>)</mo></mrow></math>");
  assert.ok(matrix && /<m:m><m:mr>/.test(matrix.omml));
  assert.match(conv.ommlToLatex(matrix.omml), /^\\left\(\\begin\{matrix\}a & b \\\\ c & d\\end\{matrix\}\\right\)$/);
  assert.equal(conv.mathmlToOmml("<math><mi>x\u0001y</mi></math>"), null);
  assert.equal(conv.mathmlToOmml("<math><mfrac><mi>a</mi></mfrac></math>"), null);
  assert.equal(conv.mathmlToOmml("<math><mfrac><mi>a</mi><mi>b</mi><mi>c</mi></mfrac></math>"), null);
  assert.equal(conv.mathmlToOmml("<math><msup><mi>x</mi></msup></math>"), null);
  assert.equal(conv.ommlToLatex(null), null);
  assert.equal(conv.ommlToLatex(5), null);
  assert.equal(conv.ommlToLatex("<m:oMath>" + "a".repeat(33000) + "</m:oMath>"), null);
  assert.equal(conv.ommlToLatex("<m:oMathX><m:r><m:t>x</m:t></m:r></m:oMathX>"), null);
  assert.equal(conv.linearText(null), "");
  assert.equal(word.parseOmml(null), null);
  assert.equal(word.parseOmml("<m:oMath><m:r><m:t>x\u0001y</m:t></m:r></m:oMath>"), null);
  const doc = { createElementNS: () => ({ setAttribute() {}, appendChild() {} }), createTextNode: () => ({}) };
  assert.equal(word.toMathML(doc, "<m:oMathX><m:r><m:t>x</m:t></m:r></m:oMathX>"), null);
  assert.ok(word.toMathML(doc, "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>"));
});

test("DOC equation input rejects corrupt LaTeX, ink strokes and saved OMML, and stale commits do not fire", async () => {
  const h = await createRunHarness([p("앞뒤")]);
  const api = h.host.__CONSORSOFFICE_DOC_MATH_EDIT__;
  const convert = h.host.__CONSORSOFFICE_DOC_MATH_CONVERT__;
  const blocks = h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
  const model = h.host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  const env = { module: "DOC", editor: h.editor, document: h.document, runs: h.host.__CONSORSOFFICE_DOC_RUNS_UI__ };

  assert.equal(api.simpleLatexToMathMl(123), null);
  for (const bad of ["", "sqrt {x", "x + 1 }", "\\frac{a}", "\\sqrt[3{x}", "x\u0001", "{".repeat(30) + "x" + "}".repeat(30)]) {
    assert.equal(api.simpleLatexToMathMl(bad), null, JSON.stringify(bad).slice(0, 40));
  }
  for (const expr of ["\\frac{x^2}{2}", "x^2 + y^2", "\\sqrt[3]{x} + \\alpha"]) {
    const made = convert.mathmlToOmml(api.simpleLatexToMathMl(expr));
    assert.ok(made, expr);
  }
  assert.equal(api.insertPreset(env, "toString"), false);
  assert.equal(api.insertPreset(env, "__proto__"), false);
  assert.equal(api.recognizeInkStrokes("bad"), "");
  assert.equal(api.recognizeInkStrokes([[[0, 0], [NaN, 4]]]), "");
  assert.equal(api.recognizeInkStrokes([[[0, 0], [Infinity, 4]]]), "");
  assert.equal(api.recognizeInkStrokes([[[0, 0], "x"]]), "");
  assert.equal(api.recognizeInkStrokes(Array.from({ length: 201 }, () => [[0, 0], [1, 1]])), "");
  assert.equal(api.recognizeInkStrokes([[[100, 30], [115, 45]], [[60, 80], [200, 82]], [[100, 120], [120, 140]]]), "\\frac{a}{b}");

  const malformed = h.document.createElement("span");
  malformed.dataset.eoOmml = "<m:oMath><m:r></m:f></m:oMath>";
  malformed.dataset.eoMathText = "x";
  assert.equal(blocks.mathRun(malformed), null);
  const spec = model.runSpecs([{ text: "x", math: "<m:oMath><m:r></m:f></m:oMath>" }], {}, (runs) => runs.map((r) => ({ t: "text", v: r.text })));
  assert.equal(spec.length, 1);
  assert.notEqual(spec[0].attrs?.class, "eo-math");
  const paren = h.document.createElement("span");
  paren.dataset.eoOmml = SIMPLE;
  paren.dataset.eoMathText = "x";
  assert.deepEqual(blocks.mathRun(paren), { text: "x", math: SIMPLE, _keepEmpty: true });

  let fired = 0;
  const page = await openStubPage(h, () => FRACTION, () => api.openFor(h.document, "", () => { fired += 1; }));
  assert.equal(byId(h, "doc-math-dialog").open, true);
  assert.ok(page.handshakes >= 1);
  api.onPortMessage({ type: "cancel" });
  await flushAsyncTurns(4);
  api.onPortMessage({ type: "commit" });
  await flushAsyncTurns(12);
  assert.equal(fired, 0, "a cancelled dialog cannot commit");
  assert.equal(byId(h, "doc-math-dialog").open, false);

  await api.openFor(h.document, "", () => { fired += 1; });
  await flushAsyncTurns(4);
  byId(h, "doc-math-dialog").close();
  await flushAsyncTurns(4);
  api.onPortMessage({ type: "commit" });
  await flushAsyncTurns(12);
  assert.equal(fired, 0, "closing the dialog clears the sink");

  await api.openFor(h.document, "", () => { fired += 1; });
  await flushAsyncTurns(4);
  await switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  api.onPortMessage({ type: "commit" });
  await flushAsyncTurns(12);
  assert.equal(fired, 0, "a module switch closes the equation dialog");
  assert.equal(byId(h, "doc-math-dialog").open, false);
});

async function openSheet() {
  const harness = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        if (body.sessionAction === "structure") return { session: "s1", formulas: [], changed: [], circular: false, merges: [], hiddenRows: [], hiddenCols: [], widths: [], rules: {} };
        return { session: "s1", changed: [], circular: false };
      }
      return { status: "ok" };
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns(15);
  return harness;
}

test("SHEET equation shapes reject corrupt OMML and do not insert into a sheet that replaced the opened one", async () => {
  const h = await openSheet();
  const win = h.document.defaultView;
  const eqApi = win.__CONSORSOFFICE_SHEET_EQUATION__;
  const layoutApi = win.__CONSORSOFFICE_SHEET_LAYOUT__;
  for (const bad of [
    null, 5, {}, "", "<script>alert(1)</script>", "<m:oMath><m:r></m:f></m:oMath>",
    "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><script>alert(1)</script>",
    "<m:oMath><m:r><m:t>x\u0001y</m:t></m:r></m:oMath>", "<m:oMathX><m:r><m:t>x</m:t></m:r></m:oMathX>",
    "<m:oMath>" + "a".repeat(33000) + "</m:oMath>",
  ]) {
    const res = await eqApi.insertEquationOmml(bad, "bad");
    assert.equal(res.ok, false, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.equal(layoutApi.shapesOf("Sheet1").length, 0);
  const res = await eqApi.insertEquationOmml(FRACTION, "a/b");
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
  const shape = layoutApi.shapesOf("Sheet1")[0];
  assert.equal(shape.mathOmml, FRACTION);
  assert.ok(h.document.querySelector('#sheet-shape-layer .sheet-shape-card[data-shape-math="1"] math'));
  assert.equal(await eqApi.updateEquationOmml(shape.id, "<m:oMath><m:r></m:f></m:oMath>", "bad"), false);
  assert.equal(layoutApi.shapesOf("Sheet1")[0].mathOmml, FRACTION);
  assert.equal(await eqApi.updateEquationOmml(shape.id, SIMPLE, "x"), true);
  await flushAsyncTurns(12);
  assert.equal(layoutApi.shapesOf("Sheet1")[0].mathOmml, SIMPLE);
  h.userClick(h.document.querySelector('#sheet-shape-layer .sheet-shape-card[data-shape-math="1"] .sheet-image-btn[data-shape-act="delete"]'));
  await flushAsyncTurns(15);
  assert.equal(layoutApi.shapesOf("Sheet1").length, 0, "deleting the equation card removes the shape");
  h.userClick(h.document.querySelector('[data-studio-menu-cmd="studio-undo"]'));
  await flushAsyncTurns(20);
  assert.equal(layoutApi.shapesOf("Sheet1")[0]?.mathOmml, SIMPLE, "undo restores the equation shape");

  const h2 = await openSheet();
  const win2 = h2.document.defaultView;
  const eq2 = win2.__CONSORSOFFICE_SHEET_EQUATION__;
  const layout2 = win2.__CONSORSOFFICE_SHEET_LAYOUT__;
  let captured = null;
  win2.__CONSORSOFFICE_DOC_MATH_EDIT__.openFor = (_document, _latex, sink) => {
    captured = sink;
    return Promise.resolve(true);
  };
  assert.equal(eq2.insert(), true);
  assert.equal(typeof captured, "function");
  h2.userClick(h2.document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(25);
  assert.equal(h2.document.querySelector('.sheet-tab-btn.active')?.dataset.sheetTab, "Sheet2");
  captured({ omml: FRACTION, text: "a/b" });
  await flushAsyncTurns(15);
  assert.equal(layout2.shapesOf("Sheet1").length, 0, "the sheet that was left is not changed");
  assert.equal(layout2.shapesOf("Sheet2").length, 0, "the newly active sheet does not receive the stale equation");
  h2.userClick(h2.document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet1"]'));
  await flushAsyncTurns(25);
  assert.equal(h2.document.querySelector('.sheet-tab-btn.active')?.dataset.sheetTab, "Sheet1");
  captured({ omml: FRACTION, text: "a/b" });
  await flushAsyncTurns(15);
  assert.equal(layout2.shapesOf("Sheet1").length, 1, "returning to the opened sheet allows the pending equation");
});

test("a pasted document equation keeps its OMML and rejects a corrupt span", async () => {
  const t = await openPasteEditor({ paragraphs: ["앞뒤"] });
  const para = t.editor.children[0];
  t.caretAt(para.firstChild, 1);
  const escaped = FRACTION.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await t.paste(clipboard({ html: `<p><span class="eo-math" data-eo-omml="${escaped}" data-eo-math-text="a/b"></span></p>`, text: "a/b" }));
  const span = t.editor.querySelector(".eo-math");
  assert.ok(span, "the equation stays an equation after paste");
  assert.equal(span.dataset.eoOmml, FRACTION);
  assert.equal(span.dataset.eoMathText, "a/b");
  assert.ok(span.querySelector("math"));
  const bad = await openPasteEditor({ paragraphs: [""] });
  bad.caretAt(bad.editor.children[0], 0);
  await bad.paste(clipboard({ html: '<p><span class="eo-math" data-eo-omml="&lt;m:oMath&gt;&lt;m:r&gt;&lt;/m:f&gt;&lt;/m:oMath&gt;" data-eo-math-text="bad"></span></p>', text: "bad" }));
  assert.equal(bad.editor.querySelector(".eo-math"), null);
});

test("SLIDE clipboard copies, pastes and deletes an equation object", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-equation-clip-pd929" });
  await flushAsyncTurns(8);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  const win = h.document.defaultView;
  const canvas = win.__CONSORSOFFICE_SLIDE_CANVAS__;
  const clip = win.__CONSORSOFFICE_SLIDE_CLIPBOARD__;
  for (const el of [...canvas.getElements()]) canvas.deleteElement(el.id);
  const el = canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "ab", math: { omml: FRACTION } });
  assert.equal(el?.math?.omml, FRACTION);
  canvas.selectElement(el.id);
  assert.equal(clip.copySelected(), true);
  assert.equal(clip.pasteClipboard(), true);
  const after = canvas.getElements();
  assert.equal(after.length, 2);
  assert.deepEqual(after[1].math, { omml: FRACTION });
  assert.notEqual(after[1].id, el.id);
  assert.equal(canvas.deleteElement(after[1].id), true);
  assert.equal(canvas.getElements().length, 1);
  assert.deepEqual(canvas.getElements()[0].math, { omml: FRACTION });
});

test("SLIDE equation normalizer, restore and stale-sink guards stay fail-closed", async () => {
  const env = {};
  loadUiModule(UI("doc-word-math.js"), env);
  loadUiModule(UI("doc-math-convert.js"), env);
  loadUiModule(UI("slide-math.js"), env);
  const math = env.__CONSORSOFFICE_SLIDE_MATH__;
  for (const bad of [
    "<x:evil/>", "", "<m:oMath><m:r></m:f></m:oMath>", "<m:oMathX><m:r><m:t>x</m:t></m:r></m:oMathX>",
    "<m:oMath><m:r><m:t>x\u0001y</m:t></m:r></m:oMath>",
    `<m:oMath>${"<m:e>".repeat(40)}${"</m:e>".repeat(40)}</m:oMath>`,
    FRACTION.repeat(400),
  ]) {
    assert.equal(math.normalize({ omml: bad }), null, bad.slice(0, 40));
  }
  assert.equal(math.normalize({ omml: SIMPLE, imageId: "img-9" }).imageId, "img-9");
  assert.equal(math.normalize({ omml: SIMPLE, imageId: "img\u00009" }).imageId, undefined);

  let current = { els: [] };
  let closed = 0;
  let captured = null;
  const document = { getElementById: () => ({ textContent: "" }) };
  env.__CONSORSOFFICE_DOC_MATH_EDIT__ = {
    openFor: (_doc, _latex, sink) => { captured = sink; return Promise.resolve(true); },
    closeAll: () => { closed += 1; },
  };
  const canvas = {
    currentSlide: () => current,
    getElements: () => current.els,
    addElement: (spec) => { current.els.push(spec); return spec; },
    updateElement: (id, patch) => {
      const el = current.els.find((x) => x.id === id);
      if (!el) return null;
      Object.assign(el, patch);
      return el;
    },
  };
  const tool = env.__CONSORSOFFICE_CREATE_SLIDE_MATH__({ document }, canvas);
  tool.run("insert-equation");
  captured({ omml: FRACTION, text: "ab" });
  assert.equal(current.els.length, 1);
  const stale = current;
  current = { els: [] };
  captured({ omml: FRACTION, text: "ab" });
  assert.equal(current.els.length, 0, "a slide switch does not receive the equation opened on the old slide");
  const el = { id: "el-1", math: { omml: FRACTION }, text: "old" };
  current.els.push(el);
  tool.change(el);
  current = { els: [] };
  captured({ omml: SIMPLE, text: "new" });
  assert.equal(el.text, "old", "an element of another slide is not edited");
  tool.closeAll();
  assert.equal(closed, 1);

  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-equation-restore-pd929" });
  await flushAsyncTurns(8);
  const win = h.document.defaultView;
  const utils = win.__CONSORSOFFICE_SHEET_UTILS__;
  const codec = win.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const existing = utils.registerDocImage(png, "png");
  const slides = codec.hydrateDecodedDeck({
    aspect: "16:9",
    images: [{ id: "mfb-1", mime: "image/png", dataBase64: png }],
    slides: [{
      title: "수식", bullets: [],
      elements: [
        { id: "raw-id", kind: "textbox", x: 10, y: 10, w: 100, h: 40, text: "x", math: { omml: SIMPLE, imageId: existing } },
        { id: "ref-id", kind: "textbox", x: 10, y: 60, w: 100, h: 40, text: "y", math: { omml: SIMPLE, imageRef: "mfb-1" } },
        { kind: "textbox", x: 10, y: 110, w: 100, h: 40, text: "z", math: { omml: SIMPLE, imageRef: "mfb-1" } },
        { id: "bad-ref", kind: "textbox", x: 10, y: 160, w: 100, h: 40, text: "q", math: { omml: SIMPLE, imageId: existing, imageRef: "missing" } },
      ],
    }],
  }, () => ({}));
  const [raw, ref, noId, bad] = slides[0].elements;
  assert.equal(raw.math.imageId, undefined, "raw imageId cannot bind another registered picture");
  assert.equal(bad.math.imageId, undefined, "missing imageRef drops the raw imageId");
  assert.ok(ref.math.imageId && ref.math.imageId !== existing);
  assert.equal(noId.math.imageId, ref.math.imageId);
  const wire = codec.serializeDeckPayload(slides, h.document, null);
  const [wireRaw, wireRef, wireNoId, wireBad] = wire.slides[0].elements;
  assert.deepEqual(wireRaw.math, { omml: SIMPLE });
  assert.deepEqual(wireBad.math, { omml: SIMPLE });
  assert.equal(wireRef.math.imageRef, wireNoId.math.imageRef);
  assert.match(wireRef.math.imageRef, /^mfb-/);
  assert.equal(wire.images.filter((image) => image.id.startsWith("mfb-")).length, 1);
});
