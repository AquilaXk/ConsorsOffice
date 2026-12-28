(function (host) {
  "use strict";

  // Paste into the document editor (`#doc-editor`). Reference implementation: `onPaste` of rhwp-studio
  // (https://github.com/edwardkim/rhwp, commit 1a76570e833917d15817415a53c09ad61ab3203f,
  // `rhwp-studio/src/engine/input-handler-keyboard.ts` lines 1934-2072, with `pasteExternalHtml` 2130-2170,
  // `pastePlainText` 419-438 and `pasteImageFile` 2173-2230, MIT, Copyright (c) 2025-2026 Edward Kim). The branches keep the
  // reference's order: the paste is taken over from the browser (`preventDefault`); in a header, footer or note only the plain
  // text is pasted (as one line); a picture file on the clipboard becomes a picture; HTML is cleaned (`doc-paste-sanitize.js`),
  // the pictures of an office or Hangul clipboard are filled in from its RTF (`doc-clipboard-images.js`), and the result goes
  // in (`doc-paste-model.js` reads it, this file puts it in); when the HTML is refused or has nothing in it, the plain text
  // goes in, one paragraph per line; the last branch is plain text.
  // The adapter differences: the reference keeps its own clipboard (`pasteInternal`) for what was copied inside the
  // editor, here the copy of the browser carries the runs as `span.eo-run` data attributes and takes the same path as any
  // HTML; there is no form mode and no object selection; the Hangul clipboard's document model (`[data-hwpjson]`) is not
  // read (that is the Hangul editor frame's); a selection is deleted and the paste is one undo step (`withUndo`).
  //
  // Where the content goes: the first block of the paste joins the block at the caret, the blocks in between follow it, and
  // the last block joins what was after the caret (`rhwp-studio` splits the paragraph at the caret the same way). Tables
  // and pictures come between the two halves. In a list the new paragraphs are items of that list; in a table cell a
  // pasted table is flattened to paragraphs.

  const MSG_TOO_LARGE = "붙여넣을 내용이 너무 커서 글자만 붙였습니다";
  const MSG_TEXT_TOO_LARGE = "붙여넣을 내용이 너무 큽니다";
  const MSG_NO_CONTENT = "붙일 클립보드 내용이 없습니다";
  const MSG_DONE = "붙여넣기 완료";
  const MSG_TEXT_ONLY_DONE = "텍스트만 유지하고 붙여넣기 완료";

  function createDocPaste(deps) {
    const { document, env, withUndo, setFeedback, getActiveModule } = deps;
    const editor = () => document.getElementById("doc-editor");
    const isDocModule = () => ["DOC", "HWP"].includes(getActiveModule());
    const {
      isFrame, zoneOf, leafBlockAt, placeCaretAt, deleteSelection,
      insertInline, insertBlocks, appendPoint, touchedTarget, ensureEditableBody,
    } = host.__CONSORSOFFICE_CREATE_DOC_PASTE_DOM__({ document, env, setFeedback });

    // ------------------------------------------------------------ the events

    function activeEditorRange(root, fallbackRange) {
      const sel = env.getSelection?.();
      const liveRange = sel?.rangeCount > 0 ? sel.getRangeAt(0) : null;
      if (liveRange && root.contains(liveRange.startContainer) && root.contains(liveRange.endContainer ?? liveRange.startContainer)) {
        return { range: liveRange, fromLive: true };
      }
      if (fallbackRange && root.contains(fallbackRange.startContainer) && root.contains(fallbackRange.endContainer ?? fallbackRange.startContainer)) {
        return { range: fallbackRange, fromLive: false };
      }
      return { range: null, fromLive: false };
    }

    // The model into the editor as one undo step; false when there was nowhere to put it.
    function insertModel(blocks, fallbackRange = null) {
      const root = editor();
      if (!root) return false;
      const sel = env.getSelection?.();
      const { range, fromLive } = activeEditorRange(root, fallbackRange);
      const inside = Boolean(range);
      // Nothing to put in (a line break alone in a header) leaves the selection where it is.
      const zone = inside ? zoneOf(root, range.startContainer) : null;
      const insertable = zone ? blocks.some((item) => item.type === "text" && item.runs.some((run) => !run.br)) : blocks.length > 0;
      if (!insertable) {
        setFeedback?.(MSG_NO_CONTENT);
        return false;
      }
      let done = false;
      withUndo(() => {
        const cut = inside && !range.collapsed ? deleteSelection(root, range) : null;
        const liveAfter = inside && fromLive && sel?.rangeCount > 0 ? sel.getRangeAt(0) : range;
        const at = cut?.start ?? (liveAfter ? { node: liveAfter.startContainer, offset: liveAfter.startOffset ?? 0 } : appendPoint(root));
        const located = leafBlockAt(root, at.node, at.offset);
        const locZone = zoneOf(root, located.block);
        const caret = locZone ? insertInline(root, located.block, located.node, located.offset, blocks) : insertBlocks(root, blocks, located);
        if (caret) {
          placeCaretAt(caret.node, caret.offset);
          done = true;
        }
        return { changed: done || cut?.deleted === true };
      });
      return done;
    }

    async function pasteImageFile(file, fallbackRange = null) {
      const limits = host.__CONSORSOFFICE_DOC_PASTE_MODEL__?.LIMITS;
      if (typeof file?.size === "number" && limits && file.size > limits.MAX_IMAGE_BYTES) {
        setFeedback?.("그림을 넣지 못했습니다: 최대 32 MiB까지 넣을 수 있습니다");
        return false;
      }
      try {
        const raw = new Uint8Array(await file.arrayBuffer());
        const images = host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__;
        const norm = await images.normalizeClipboardImageBytes(raw, file.type || file.name || "", env);
        if (norm.error) {
          setFeedback?.(norm.error);
          return false;
        }
        if (!isDocModule() || !editor()) return false;
        const api = host.__CONSORSOFFICE_DOC_IMAGE_API__;
        const check = api?.validateImageBytes?.(norm.bytes);
        if (check?.error) {
          setFeedback?.(check.error);
          return false;
        }
        const ok = insertModel([{ type: "image", bytes: norm.bytes, hint: file.name || file.type || "" }], fallbackRange);
        if (ok) setFeedback?.(MSG_DONE);
        return ok;
      } catch {
        setFeedback?.("그림을 넣지 못했습니다");
        return false;
      }
    }

    // Ref `pastePlainText`. `doneMessage` is what the status line says when the text went in.
    function pasteText(text, doneMessage = MSG_DONE, fallbackRange = null) {
      const parsed = host.__CONSORSOFFICE_DOC_PASTE_MODEL__.parseText(text);
      if (parsed.error === "limit") {
        setFeedback?.(MSG_TEXT_TOO_LARGE);
        return false;
      }
      if (parsed.error) {
        setFeedback?.(MSG_NO_CONTENT);
        return false;
      }
      if (insertModel(parsed.blocks, fallbackRange)) {
        setFeedback?.(doneMessage);
        return true;
      }
      return false;
    }

    // Ref `pasteExternalHtml`: cleaned HTML, and the plain text when the HTML has nothing to paste or is refused.
    // `transform` (the 서식 병합 of the paste options) changes the model before it goes in; it never sees the page's DOM.
    function pasteExternalHtml(html, text, fallbackRange = null, transform = null) {
      const cleaned = host.__CONSORSOFFICE_DOC_PASTE_SANITIZE__.sanitizeOfficeHtml(html);
      const parsed = host.__CONSORSOFFICE_DOC_PASTE_MODEL__.parseHtml(cleaned, env);
      if (parsed.blocks) {
        if (insertModel(transform ? transform(parsed.blocks) : parsed.blocks, fallbackRange)) {
          setFeedback?.(MSG_DONE);
          return true;
        }
        return false;
      }
      if (text) return pasteText(text, parsed.error === "limit" ? MSG_TOO_LARGE : MSG_DONE, fallbackRange);
      if (parsed.error === "limit") setFeedback?.(MSG_TEXT_TOO_LARGE);
      return false;
    }

    async function pasteHtmlOrText(html, text, rtf, { fallbackRange = null, requireLiveCaret = false, transform = null } = {}) {
      const limits = host.__CONSORSOFFICE_DOC_PASTE_MODEL__.LIMITS;
      if (html.length > limits.MAX_HTML_CHARS) {
        if (text) return pasteText(text, MSG_TOO_LARGE, fallbackRange);
        setFeedback?.(MSG_TEXT_TOO_LARGE);
        return false;
      }
      if (!html) return pasteText(text, MSG_DONE, fallbackRange);
      const images = host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__;
      if (!images.needsAsyncImagePrep(html, rtf)) {
        return pasteExternalHtml(html, text, fallbackRange, transform);
      }
      // Prepare RTF/GIF/SVG pictures, then paste only if the document window is still active (and caret remains if event paste).
      let merged = html;
      try {
        merged = await images.prepareClipboardHtmlImages(html, rtf, env);
      } catch {
        // without converted pictures the rest of the HTML is still pasted
      }
      const root = editor();
      if (!isDocModule() || !root) return false;
      if (requireLiveCaret) {
        const now = env.getSelection?.();
        const caret = now?.rangeCount > 0 ? now.getRangeAt(0).startContainer : null;
        if (!caret || !root.contains(caret)) return false;
      }
      return pasteExternalHtml(merged, text, fallbackRange, transform);
    }

    function defaultPasteMode() {
      return host.__CONSORSOFFICE_DOC_OPTIONS__?.getAll?.().defaultPasteMode || "keep";
    }

    function pasteBlocked(root) {
      if (!host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(root)) return false;
      setFeedback?.("편집 제한이 적용된 문서입니다");
      return true;
    }

    // Ref `onPaste`.
    function onPaste(event) {
      if (!isDocModule()) return;
      const root = editor();
      const data = event.clipboardData;
      if (!root || !data) return;
      event.preventDefault?.();
      if (pasteBlocked(root)) return;
      const html = data.getData("text/html") || "";
      const text = data.getData("text/plain") || "";
      const rtf = data.getData("text/rtf") || "";
      const sel = env.getSelection?.();
      const caretNode = sel?.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
      // A header, footer or note takes the plain text only.
      if (caretNode && root.contains(caretNode) && zoneOf(root, caretNode)) {
        if (text) pasteText(text);
        return;
      }
      const mode = defaultPasteMode();
      if (mode === "text" && text) {
        pasteText(text, MSG_TEXT_ONLY_DONE);
        return;
      }
      // A picture file on the clipboard becomes a picture.
      for (const item of Array.from(data.items || [])) {
        if (item.kind === "file" && String(item.type).startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            void pasteImageFile(file);
            return;
          }
        }
      }
      const transform = mode === "merge" ? host.__CONSORSOFFICE_DOC_PASTE_MODEL__?.mergeFormatting : null;
      void pasteHtmlOrText(html, text, rtf, { requireLiveCaret: imagesNeedAsync(html, rtf), transform });
    }

    function imagesNeedAsync(html, rtf) {
      const limits = host.__CONSORSOFFICE_DOC_PASTE_MODEL__.LIMITS;
      return Boolean(html && html.length <= limits.MAX_HTML_CHARS && host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__?.needsAsyncImagePrep(html, rtf));
    }

    async function pasteFromClipboard(fallbackRange, fallbackReadText) {
      const root = editor();
      if (!root || !isDocModule() || pasteBlocked(root)) return false;
      const mode = defaultPasteMode();
      if (mode === "text") return pasteTextOnly(fallbackRange, fallbackReadText);
      const transform = mode === "merge" ? host.__CONSORSOFFICE_DOC_PASTE_MODEL__?.mergeFormatting : null;
      const { range } = activeEditorRange(root, fallbackRange);
      const inZone = Boolean(range && zoneOf(root, range.startContainer));
      const limits = host.__CONSORSOFFICE_DOC_PASTE_MODEL__.LIMITS;
      const images = host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__;
      const clip = env.navigator?.clipboard;
      if (clip && typeof clip.read === "function") {
        try {
          for (const item of await clip.read()) {
            const types = Array.from(item.types || []);
            const imgType = !inZone ? types.find((t) => String(t).startsWith("image/")) : null;
            if (imgType && !types.includes("text/html")) {
              return await pasteImageFile(await item.getType(imgType), range);
            }
            const htmlBlob = !inZone && types.includes("text/html") ? await item.getType("text/html") : null;
            const plainBlob = types.includes("text/plain") ? await item.getType("text/plain") : null;
            if (plainBlob && plainBlob.size > limits.MAX_TEXT_CHARS * 4) {
              setFeedback?.(MSG_TEXT_TOO_LARGE);
              return false;
            }
            const plain = plainBlob ? await plainBlob.text() : "";
            if (htmlBlob) {
              if (htmlBlob.size > limits.MAX_HTML_CHARS * 3) {
                if (plain) return pasteText(plain, MSG_TOO_LARGE, range);
                setFeedback?.(MSG_TEXT_TOO_LARGE);
                return false;
              }
              const html = await htmlBlob.text();
              const rtfBlob = types.includes("text/rtf") ? await item.getType("text/rtf") : null;
              const rtf = rtfBlob && rtfBlob.size <= images.LIMITS.MAX_RTF_CHARS ? await rtfBlob.text() : "";
              if (html || plain) return await pasteHtmlOrText(html, plain, rtf, { fallbackRange: range, transform });
            }
            if (plain) return pasteText(plain, MSG_DONE, range);
          }
        } catch {
          // Permission denied or clipboard.read unavailable: fall back to text-only clipboard read.
        }
      }
      const text = typeof fallbackReadText === "function" ? await fallbackReadText() : "";
      if (!text) {
        setFeedback?.(MSG_NO_CONTENT);
        return false;
      }
      return pasteText(text, MSG_DONE, range);
    }

    // 붙여넣기 옵션 > 텍스트만 유지: the clipboard's plain text only, in the look of the place it goes to.
    async function pasteTextOnly(fallbackRange, fallbackReadText) {
      const root = editor();
      if (!root || !isDocModule() || pasteBlocked(root)) return false;
      const { range } = activeEditorRange(root, fallbackRange);
      let text = "";
      try {
        text = (await env.navigator?.clipboard?.readText?.()) ?? "";
      } catch {
        // Permission denied: the caller's reader (the system clipboard of the shell) is the fallback.
      }
      if (!text && typeof fallbackReadText === "function") text = await fallbackReadText();
      if (!text) {
        setFeedback?.(MSG_NO_CONTENT);
        return false;
      }
      return pasteText(text, MSG_TEXT_ONLY_DONE, range);
    }

    // ------------------------------------------------------------ 붙여넣기 옵션 and 선택하여 붙여넣기 (PD-446)
    // Every format goes through the paths above: HTML through the clean-up and the inert parser into the model (`doc-paste-sanitize.js`,
    // `doc-paste-model.js`: only text and the values the editor checks reach the page, with the limits of those files), a picture
    // through the same size, header and format check as a pasted picture file, text as lines.

    const MSG_NO_PICTURE = "그림으로 붙여넣을 내용이 없습니다";
    const model = () => host.__CONSORSOFFICE_DOC_PASTE_MODEL__;

    // What the clipboard holds by format: `{ html, text, rtf, image }` (strings, the picture a Blob). A format over its limit is
    // not given (`htmlTooLarge`, `textTooLarge` say so), so nothing that the plain paste refuses is parsed or listed.
    async function readClipboardFormats(fallbackReadText) {
      const { LIMITS: limits } = model();
      const found = { html: "", text: "", rtf: "", image: null, htmlTooLarge: false, textTooLarge: false, rtfTooLarge: false };
      const clip = env.navigator?.clipboard;
      if (clip && typeof clip.read === "function") {
        try {
          for (const item of await clip.read()) {
            const types = Array.from(item.types || []);
            const imageType = types.find((t) => String(t).startsWith("image/"));
            if (imageType && !found.image) found.image = await item.getType(imageType);
            if (types.includes("text/plain") && !found.text && !found.textTooLarge) {
              const blob = await item.getType("text/plain");
              if (blob.size > limits.MAX_TEXT_CHARS * 4) found.textTooLarge = true;
              else found.text = await blob.text();
            }
            if (types.includes("text/html") && !found.html && !found.htmlTooLarge) {
              const blob = await item.getType("text/html");
              if (blob.size > limits.MAX_HTML_CHARS * 3) found.htmlTooLarge = true;
              else found.html = await blob.text();
            }
            if (types.includes("text/rtf") && !found.rtf && !found.rtfTooLarge) {
              const blob = await item.getType("text/rtf");
              if (blob.size > host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__.LIMITS.MAX_RTF_CHARS) found.rtfTooLarge = true;
              else found.rtf = await blob.text();
            }
          }
        } catch {
          // Permission denied or clipboard.read unavailable: the text-only read below.
        }
      }
      if (!found.text && !found.textTooLarge && !found.html && !found.image) {
        try {
          found.text = (await clip?.readText?.()) ?? "";
        } catch {
          // Permission denied: the caller's reader (the system clipboard of the shell) is the fallback.
        }
        if (!found.text && typeof fallbackReadText === "function") found.text = (await fallbackReadText()) ?? "";
        if (found.text.length > limits.MAX_TEXT_CHARS * 4) found.text = "";
      }
      return found;
    }

    const htmlUsable = (found) => Boolean(found.html) && found.html.length <= model().LIMITS.MAX_HTML_CHARS;

    // The HTML of the clipboard's RTF (`doc-rtf.js`): read once for the format list and again for the paste. Over the
    // model's limits the reader gives nothing back and the caller falls back to the plain text.
    function rtfHtmlOf(found) {
      if (!found.rtf) return "";
      if (typeof found._rtfHtml === "string") return found._rtfHtml;
      found._rtfHtml = host.__CONSORSOFFICE_DOC_RTF__?.rtfToHtml(found.rtf) || "";
      return found._rtfHtml;
    }

    // 그림: the picture of the clipboard, else the pictures of its HTML (an office or Hangul clipboard's from its RTF too). The
    // text is not turned into a picture.
    async function pastePicture(found, range) {
      if (found.image) return pasteImageFile(found.image, range);
      if (htmlUsable(found)) {
        const images = host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__;
        let html = found.html;
        if (images.needsAsyncImagePrep(html, found.rtf)) {
          try {
            html = await images.prepareClipboardHtmlImages(html, found.rtf, env);
          } catch {
            // the pictures that need no conversion are still pasted
          }
        }
        if (!isDocModule() || !editor()) return false;
        const parsed = model().parseHtml(host.__CONSORSOFFICE_DOC_PASTE_SANITIZE__.sanitizeOfficeHtml(html), env);
        const pictures = parsed.blocks ? model().picturesOf(parsed.blocks) : [];
        if (pictures.length > 0 && insertModel(pictures, range)) {
          setFeedback?.(MSG_DONE);
          return true;
        }
      }
      // No picture on the clipboard: its text, rich HTML, or RTF is drawn as a picture (PD-557, PD-1103). When the clipboard
      // holds nothing usable and editor body text is selected, that selection is converted to an inline picture in one undo
      // step (PD-1103). Over-limit clipboard payloads fail closed instead of falling back.
      const textPicture = found.htmlTooLarge || found.rtfTooLarge ? null : host.__CONSORSOFFICE_DOC_TEXT_PICTURE__;
      let png = textPicture ? await textPicture.rasterize(found, env) : null;
      let picName = "붙여넣은 그림.png";
      const root = editor();
      if ((!png || png.byteLength === 0) && textPicture && root && !found.htmlTooLarge && !found.textTooLarge && !found.rtfTooLarge && range && !range.collapsed && !zoneOf(root, range.startContainer) && !zoneOf(root, range.endContainer ?? range.startContainer)) {
        png = await textPicture.rasterizeSelection(root, range, env);
        picName = "선택한 글 그림.png";
      }
      if (png && png.byteLength > 0) {
        const file = {
          size: png.byteLength,
          type: "image/png",
          name: picName,
          arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
        };
        return pasteImageFile(file, range);
      }
      setFeedback?.(found.rtfTooLarge || found.htmlTooLarge || found.textTooLarge ? MSG_TEXT_TOO_LARGE : MSG_NO_PICTURE);
      return false;
    }

    // `kind`: "keep" (원본 서식 유지: HTML as it is), "merge" (서식 병합), "picture" (그림) or "text" (서식 없는 텍스트). With no
    // HTML the picture or the text of the clipboard goes in, as for any paste.
    async function pasteFormats(found, kind, range) {
      if (kind === "picture") return pastePicture(found, range);
      if (kind === "text" && found.text) return pasteText(found.text, MSG_TEXT_ONLY_DONE, range);
      if (kind === "rtf") {
        const rtfHtml = rtfHtmlOf(found);
        if (rtfHtml) return pasteHtmlOrText(rtfHtml, found.text, "", { fallbackRange: range, transform: null });
        if (found.text) return pasteText(found.text, MSG_DONE, range);
        setFeedback?.(found.rtfTooLarge ? MSG_TEXT_TOO_LARGE : MSG_NO_CONTENT);
        return false;
      }
      if (kind !== "text" && htmlUsable(found)) {
        const transform = kind === "merge" ? model().mergeFormatting : null;
        return pasteHtmlOrText(found.html, found.text, found.rtf, { fallbackRange: range, transform });
      }
      if (kind !== "text" && found.image && !found.text) return pasteImageFile(found.image, range);
      if (found.text) return pasteText(found.text, found.htmlTooLarge ? MSG_TOO_LARGE : MSG_DONE, range);
      setFeedback?.(found.textTooLarge || found.htmlTooLarge || found.rtfTooLarge ? MSG_TEXT_TOO_LARGE : MSG_NO_CONTENT);
      return false;
    }

    // The paste options of the menu: read the clipboard now, paste as `kind`.
    async function pasteWith(kind, fallbackRange, fallbackReadText) {
      const root = editor();
      if (!root || !isDocModule() || pasteBlocked(root)) return false;
      const { range } = activeEditorRange(root, fallbackRange);
      return pasteFormats(await readClipboardFormats(fallbackReadText), kind, range);
    }

    // The selection a dialog has to paste into later: a copy of the live range (the dialog takes the focus).
    function rangeForLater() {
      const root = editor();
      const { range } = root ? activeEditorRange(root, null) : { range: null };
      return range?.cloneRange?.() ?? range;
    }

    // Deletes the current selection in one undo step (Pages 편집 ▸ 삭제, PD-480).
    function deleteSelectedContent() {
      const root = editor();
      if (!root || !isDocModule() || pasteBlocked(root)) return false;
      const sel = env.getSelection?.();
      if (!sel || sel.rangeCount === 0) return false;
      const range = sel.getRangeAt(0);
      if (!range || range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer ?? range.startContainer)) return false;
      const startBlk = touchedTarget(root, range.startContainer);
      const endBlk = touchedTarget(root, range.endContainer ?? range.startContainer);
      const touched = endBlk && endBlk !== startBlk ? [startBlk, endBlk] : [startBlk];
      let deleted = false;
      withUndo(() => {
        if (typeof range.deleteContents === "function") {
          const cut = deleteSelection(root, range);
          deleted = Boolean(cut?.deleted);
        } else if (range.startContainer === root && range.endContainer === root) {
          const kids = Array.from(root.childNodes);
          const lo = Math.max(0, Math.min(kids.length, range.startOffset ?? 0));
          const hi = Math.max(lo, Math.min(kids.length, range.endOffset ?? lo));
          for (let i = lo; i < hi; i += 1) {
            const n = kids[i];
            if (!isFrame(n) && !(n.nodeType === 1 && n.classList?.contains("doc-page-layer")) && n.parentNode === root) {
              root.removeChild(n);
              deleted = true;
            }
          }
        } else if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
          const text = String(range.startContainer.nodeValue ?? "");
          range.startContainer.nodeValue = text.slice(0, range.startOffset) + text.slice(range.endOffset);
          deleted = true;
        }
        if (deleted) ensureEditableBody(root, touched);
        return { changed: deleted };
      });
      if (deleted) setFeedback?.("선택 항목 삭제 완료");
      return deleted;
    }

    // Selects every body run whose character format matches the caret or selection start (PD-574).
    function selectSimilarFormatting() {
      const root = editor();
      if (!root || !isDocModule()) return false;
      const sel = env.getSelection?.();
      const { range } = activeEditorRange(root, null);
      if (!sel || !range) return false;
      const runs = host.__CONSORSOFFICE_DOC_RUNS__;
      if (!runs?.collectTextNodes || !runs?.formatOfText || !runs?.sameFormat) return false;
      const excluded = (el) => Boolean(el.closest?.("[data-eo-hf], [data-eo-notes], [data-eo-comments]"));
      const texts = runs.collectTextNodes(root, root, excluded).filter((node) => String(node.data ?? "").trim() !== "");
      if (texts.length === 0) {
        setFeedback?.("비슷한 서식을 가진 텍스트가 없습니다");
        return false;
      }
      const start = range.startContainer;
      const startEl = start?.nodeType === 1 ? start : start?.parentElement;
      if (excluded(startEl)) {
        setFeedback?.("비슷한 서식을 가진 텍스트가 없습니다");
        return false;
      }
      let source = start?.nodeType === 3 && texts.includes(start) ? start : null;
      if (!source) source = texts.find((node) => runs.comparePoints(root, node, 0, start, range.startOffset) >= 0) ?? texts[texts.length - 1];
      const format = runs.formatOfText(source, root);
      const matches = texts.filter((node) => runs.sameFormat(runs.formatOfText(node, root), format));
      if (matches.length === 0) {
        setFeedback?.("비슷한 서식을 가진 텍스트가 없습니다");
        return false;
      }
      const last = matches[matches.length - 1];
      const next = root.ownerDocument.createRange();
      next.setStart(matches[0], 0);
      next.setEnd(last, String(last.data ?? "").length);
      sel.removeAllRanges();
      sel.addRange(next);
      root.focus?.();
      setFeedback?.("비슷한 서식의 텍스트 선택 완료");
      return true;
    }

    // Selects all body content in the document editor (excluding trailing meta nodes, PD-479).
    function selectAllContent() {
      const root = editor();
      if (!root || !isDocModule()) return false;
      const sel = env.getSelection?.();
      const range = document.createRange?.();
      if (!sel || !range) return false;
      const children = Array.from(root.childNodes);
      const firstIdx = children.findIndex((n) => !isFrame(n) && !(n.nodeType === 1 && n.classList?.contains("doc-page-layer")));
      let lastIdx = -1;
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const n = children[i];
        if (!isFrame(n) && !(n.nodeType === 1 && n.classList?.contains("doc-page-layer"))) {
          lastIdx = i;
          break;
        }
      }
      if (firstIdx < 0 || lastIdx < firstIdx) return false;
      range.setStart(root, firstIdx);
      range.setEnd(root, lastIdx + 1);
      sel.removeAllRanges();
      sel.addRange(range);
      root.focus?.();
      setFeedback?.("모두 선택 완료");
      return true;
    }

    const api = { bind, onPaste, insertModel, pasteFromClipboard, pasteTextOnly, pasteWith, pasteFormats, readClipboardFormats, rangeForLater, htmlUsable, rtfHtml: rtfHtmlOf, deleteSelection: deleteSelectedContent, selectAllContent, selectSimilarFormatting };

    function bind() {
      editor()?.addEventListener("paste", onPaste);
      const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
      commands?.register("paste-text-only", () => void pasteTextOnly(null, null));
      commands?.register("paste-keep-source", () => void pasteFromClipboard(null, null));
      commands?.register("paste-merge", () => void pasteWith("merge", null, null));
      commands?.register("paste-picture", () => void pasteWith("picture", null, null));
      commands?.register("paste-special", () => void host.__CONSORSOFFICE_DOC_PASTE_SPECIAL__?.open(api));
      commands?.register("edit-delete", () => void deleteSelectedContent());
      commands?.register("edit-select-all", () => void selectAllContent());
      commands?.register("edit-select-similar", () => void selectSimilarFormatting());
    }

    return api;
  }

  host.__CONSORSOFFICE_CREATE_DOC_PASTE__ = createDocPaste;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
