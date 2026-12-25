(function (host) {
  "use strict";

  // 삽입 > 수식 of the slide editor (PD-408). An equation is a text box that holds OMML (`math` on the element, the wire form's
  // name): the dialog is the one of the word processor window (PD-405: the input field in its sandboxed frame, `doc-math-edit.js`),
  // which gives LaTeX and MathML; the MathML becomes the OMML the file keeps (`doc-math-convert.js`) and `doc-word-math.js` draws it
  // back as MathML. A PPTX keeps it as `a14:m` in `mc:AlternateContent` with the picture a reader without equations shows
  // (`mc:Fallback`); that picture travels with the element as `math.imageId` (a registered picture) and goes to the save as an
  // `imageRef` of the deck's picture table, so a save writes back the picture the file came with.
  // Reuse (구현 원칙 3단계): (1) the field library, the converters, the frame and the MathML drawing are the word processor window's;
  // (2) the dialog and the canvas of the slide editor are used as they are; (3) the sink that lets the dialog hand its result to
  // the slide, the picture hand-over and the element handling are written here. The OMML is bounded as the engine bounds it
  // (32 KiB, 2,000 elements, depth 24: `withinBounds`).
  const MAX_OMML_CHARS = 32768;
  const MAX_ID_CHARS = 64;
  const MAX_PICTURE_BYTES = 16 * 1048576;
  const INVALID_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
  const BOX = Object.freeze({ w: 320, h: 80, fontSizePt: 28 });
  const MSG_NO_EDIT = "이 수식은 편집할 수 없습니다";
  const MSG_NO_TOOL = "수식 입력 도구를 불러오지 못했습니다";

  const convert = () => host.__CONSORSOFFICE_DOC_MATH_CONVERT__;

  // The wire form of `raw.math`: the OMML of one equation within the bounds, and the picture it falls back to by its id.
  function normalize(raw) {
    const omml = raw?.omml;
    if (typeof omml !== "string" || !omml.startsWith("<m:oMath") || omml.length > MAX_OMML_CHARS) return null;
    // Without the converter the bounds cannot be checked, so nothing is kept.
    if (!convert()?.withinBounds(omml)) return null;
    const out = { omml };
    const imageId = raw.imageId;
    if (typeof imageId === "string" && imageId !== "" && imageId.length <= MAX_ID_CHARS && !INVALID_CONTROL.test(imageId)) out.imageId = imageId;
    return out;
  }

  // The element's text as MathML (the box then holds nothing else); false when the equation cannot be drawn.
  function paint(document, node, el) {
    const math = host.__CONSORSOFFICE_DOC_WORD_MATH__?.toMathML(document, el.math?.omml);
    if (!math) return false;
    node.replaceChildren(math);
    node.classList.add("slide-math");
    return true;
  }

  // The pictures equations fall back to, between the deck payload and the registry of pictures.
  function wirePayload(payload) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const table = new Map();
    const slides = Array.isArray(payload?.slides) ? payload.slides : [];
    for (const slide of slides) {
      for (const el of Array.isArray(slide?.elements) ? slide.elements : []) {
        if (!el?.math || typeof el.math !== "object") continue;
        const id = el.math.imageId;
        if (id === undefined) continue;
        const data = typeof id === "string" ? utils?.getDocImage?.(id)?.base64 : null;
        if (!data) {
          delete el.math.imageId;
          continue;
        }
        if (!table.has(id)) table.set(id, { id: "mfb-" + (table.size + 1), mime: "image/png", dataBase64: data });
        el.math = { omml: el.math.omml, imageRef: table.get(id).id };
      }
    }
    if (table.size > 0) payload.images = [...(Array.isArray(payload.images) ? payload.images : []), ...table.values()];
    return payload;
  }

  function hydrate(res, slides) {
    const rawSlides = Array.isArray(res?.slides) ? res.slides : [];
    const wantedRefs = new Set();
    for (const raw of rawSlides) {
      for (const rawEl of Array.isArray(raw?.elements) ? raw.elements : []) {
        const ref = rawEl?.math?.imageRef;
        if (typeof ref === "string") wantedRefs.add(ref);
      }
    }
    const ext = host.__CONSORSOFFICE_SLIDE_EXT__, codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const pictures = wantedRefs.size > 0
      ? ext.registerPictures(
          (Array.isArray(res?.images) ? res.images : []).filter((e) => wantedRefs.has(e?.id)),
          codec.parseImageHeader,
          MAX_PICTURE_BYTES,
        )
      : new Map();
    rawSlides.forEach((raw, i) => {
      const opened = Array.isArray(slides?.[i]?.elements) ? slides[i].elements : [];
      const queues = new Map();
      for (const el of opened) {
        const id = String(el?.id ?? "");
        if (!queues.has(id)) queues.set(id, []);
        queues.get(id).push(el);
      }
      const rawEls = Array.isArray(raw?.elements) ? raw.elements : [];
      rawEls.forEach((rawEl, j) => {
        const fallbackId = "el-" + (j + 1);
        const id = String(rawEl?.id || fallbackId).trim().slice(0, 64) || fallbackId;
        const el = queues.get(id)?.shift();
        if (!el?.math) return;
        delete el.math.imageId;
        const ref = rawEl?.math?.imageRef;
        const pic = typeof ref === "string" ? pictures.get(ref) : null;
        if (pic) el.math.imageId = pic.imageId;
      });
    });
    return slides;
  }

  const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  if (codec) {
    const serialize = codec.serializeDeckPayload, open = codec.hydrateDecodedDeck;
    codec.serializeDeckPayload = (...args) => wirePayload(serialize(...args));
    codec.hydrateDecodedDeck = (res, createEmpty) => hydrate(res, open(res, createEmpty));
  }

  function createSlideMath(deps, canvas) {
    const { document } = deps;
    const say = (msg) => {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = msg;
    };
    const editor = () => host.__CONSORSOFFICE_DOC_MATH_EDIT__;

    function insert() {
      const edit = editor();
      if (!edit?.openFor) return say(MSG_NO_TOOL);
      const slide = canvas.currentSlide?.() ?? null;
      return edit.openFor(document, "", (made) => {
        if (!made?.omml || (canvas.currentSlide?.() ?? null) !== slide) return;
        const stagger = (canvas.getElements().length % 4) * 18;
        const added = canvas.addElement({ kind: "textbox", x: 100 + stagger, y: 130 + stagger, ...BOX, text: made.text, math: { omml: made.omml } });
        if (added) say("수식 삽입 완료");
      });
    }

    // The equation `el` holds, opened to change: its OMML as LaTeX; one with an element that has no LaTeX is not opened.
    function change(el) {
      const edit = editor(), latex = el?.math ? convert()?.ommlToLatex(el.math.omml) : null;
      if (!edit?.openFor) return say(MSG_NO_TOOL);
      if (latex === null || latex === undefined) return say(MSG_NO_EDIT);
      const slide = canvas.currentSlide?.() ?? null;
      return edit.openFor(document, latex, (made) => {
        if (!made?.omml || (canvas.currentSlide?.() ?? null) !== slide) return;
        const updated = canvas.updateElement(el.id, { text: made.text, math: { omml: made.omml, imageId: undefined } });
        if (updated) say("수식 변경 완료");
      });
    }

    function run(act) {
      if (act !== "insert-equation") return false;
      insert();
      return true;
    }

    return { bind() {}, run, change, closeAll() { host.__CONSORSOFFICE_DOC_MATH_EDIT__?.closeAll?.(document); } };
  }

  host.__CONSORSOFFICE_SLIDE_MATH__ = { normalize, paint, wirePayload, hydrate, change: null };
  host.__CONSORSOFFICE_CREATE_SLIDE_MATH__ = (deps, canvas) => {
    const tool = createSlideMath(deps, canvas);
    host.__CONSORSOFFICE_SLIDE_MATH__.change = tool.change;
    return tool;
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
