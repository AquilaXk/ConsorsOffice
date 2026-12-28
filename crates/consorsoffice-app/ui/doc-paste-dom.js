(function (host) {
  "use strict";

  // DOM node builders, caret/range helpers, and block splicing for document paste (extracted from doc-paste.js, PD-483).
  const TEXT_BLOCK = /^(?:P|H[1-6]|LI|BLOCKQUOTE|PRE|DIV|DD|DT|FIGCAPTION)$/;
  const CELL_TAGS = new Set(["TD", "TH"]);
  const LIST_TAGS = new Set(["UL", "OL"]);
  const TABLE_STRUCTURE = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR"]);
  // What the browser copies to the half of a split block and must not be on both: the page break mark and the frame copy mark.
  const SPLIT_UNIQUE_DATA = ["eoBreak", "eoFrameCopy"];

  const tagOf = (el) => String(el?.tagName || "").toUpperCase();
  const isElement = (node) => node?.nodeType === 1;

  // The block that keeps the part of `block` after the point `(node, offset)`: the nodes after the point move into a clone of
  // each ancestor up to `block`, so a run that the point is inside is split in two runs of the same format.
  function splitUpTo(block, node, offset) {
    let parent = node;
    let next;
    if (node.nodeType === 3) {
      next = offset >= node.data.length ? node.nextSibling : offset <= 0 ? node : node.splitText(offset);
      parent = node.parentNode;
    } else {
      next = node.childNodes[offset] ?? null;
    }
    let right = null;
    for (;;) {
      const copy = parent.cloneNode(false);
      if (right) copy.appendChild(right);
      while (next) {
        const following = next.nextSibling;
        copy.appendChild(next);
        next = following;
      }
      right = copy;
      if (parent === block) break;
      next = parent.nextSibling;
      parent = parent.parentNode;
    }
    return right;
  }

  // A block with no text, or with only the line break that keeps an empty block open.
  const isEmptyBlock = (block) => !Array.from(block.childNodes).some((n) => (n.nodeType === 3 ? n.data !== "" : tagOf(n) !== "BR" || n !== block.lastChild));

  function createDocPasteDom({ document, env, setFeedback }) {
    const R = () => host.__CONSORSOFFICE_DOC_RUNS__;
    const grid = () => host.__CONSORSOFFICE_DOC_TABLE_GRID__;

    function runNode(run) {
      if (run.br) return document.createElement("br");
      if (run.math) {
        const conv = host.__CONSORSOFFICE_DOC_MATH_CONVERT__;
        if (!conv?.withinBounds?.(run.math)) return document.createTextNode(String(run.text ?? ""));
        const span = document.createElement("span");
        span.className = "eo-math";
        span.setAttribute("contenteditable", "false");
        span.dataset.eoOmml = run.math;
        span.dataset.eoMathText = String(run.text ?? "");
        const math = host.__CONSORSOFFICE_DOC_WORD_MATH__?.toMathML?.(document, run.math);
        if (math) span.appendChild(math);
        return span;
      }
      const text = document.createTextNode(run.text);
      if (!run.fmt || Object.keys(run.fmt).length === 0) return text;
      const span = R().createRun(document, run.fmt);
      span.appendChild(text);
      return span;
    }

    // The inline nodes of runs; neighbours with the same address share one link element.
    function inlineNodes(runs) {
      const nodes = [];
      let link = null;
      let href = null;
      for (const run of runs) {
        const node = runNode(run);
        if (!run.href) {
          link = null;
          href = null;
          nodes.push(node);
          continue;
        }
        if (link === null || href !== run.href) {
          link = document.createElement("a");
          link.setAttribute("href", run.href);
          link.dataset.eoLink = "1";
          href = run.href;
          nodes.push(link);
        }
        link.appendChild(node);
      }
      return nodes;
    }

    function appendInline(parent, runs) {
      for (const node of inlineNodes(runs)) parent.appendChild(node);
    }

    function styleBlock(el, item) {
      if (item.align) el.style.textAlign = item.align;
      return el;
    }

    function listElement(item) {
      const list = document.createElement(item.list === "ol" ? "ol" : "ul");
      if (item.list === "task") {
        list.className = "eo-task-list";
        list.dataset.eoList = "task";
      }
      return list;
    }

    function listItemElement(item) {
      const li = styleBlock(document.createElement("li"), item);
      if (item.level > 0) li.dataset.eoListLevel = String(item.level);
      if (item.list === "ol" && item.listNumber) li.dataset.eoListNum = item.listNumber;
      if (item.list === "task") li.dataset.eoChecked = item.checked ? "true" : "false";
      appendInline(li, item.runs);
      if (item.runs.length === 0) li.appendChild(document.createElement("br"));
      return li;
    }

    function plainBlockElement(item) {
      const tag = /^h[1-6]$/.test(item.tag) ? item.tag : "p";
      const el = styleBlock(document.createElement(tag), item);
      appendInline(el, item.runs);
      if (item.runs.length === 0) el.appendChild(document.createElement("br"));
      return el;
    }

    const flattenTables = (blocks) => blocks.flatMap((item) => (item.type === "table" ? flattenTables(item.rows.flat().flatMap((cell) => cell.blocks)) : [item]));

    function cellNodes(blocks, place) {
      const nodes = blocksToNodes(flattenTables(blocks), place);
      if (nodes.length === 1 && tagOf(nodes[0]) === "P" && !nodes[0].getAttribute("style")) return Array.from(nodes[0].childNodes);
      return nodes.length === 0 ? [document.createElement("br")] : nodes;
    }

    function tableElement(item) {
      const table = document.createElement("table");
      table.className = "doc-inline-table";
      const body = document.createElement("tbody");
      table.appendChild(body);
      for (const row of item.rows) {
        const tr = document.createElement("tr");
        for (const cellItem of row) {
          const td = document.createElement("td");
          if (cellItem.colSpan > 1) td.colSpan = cellItem.colSpan;
          if (cellItem.rowSpan > 1) td.rowSpan = cellItem.rowSpan;
          for (const node of cellNodes(cellItem.blocks, { table, cell: td })) td.appendChild(node);
          tr.appendChild(td);
        }
        body.appendChild(tr);
      }
      return table;
    }

    function imageElement(item, place) {
      const made = host.__CONSORSOFFICE_DOC_IMAGE_API__?.createImageElement(item.bytes, item.hint, place);
      if (made?.error) setFeedback?.(made.error);
      return made?.img ?? null;
    }

    const sameList = (el, item) => tagOf(el) === (item.list === "ol" ? "OL" : "UL") && (el.dataset.eoList === "task") === (item.list === "task");

    // The block-level nodes of blocks, consecutive list items in one list.
    function blocksToNodes(blocks, place) {
      const nodes = [];
      let list = null;
      for (const item of blocks) {
        if (item.type === "text" && item.list) {
          if (!list || !sameList(list, item)) {
            list = listElement(item);
            nodes.push(list);
          }
          list.appendChild(listItemElement(item));
          continue;
        }
        list = null;
        const node = item.type === "text" ? plainBlockElement(item) : item.type === "image" ? imageElement(item, place) : tableElement(item);
        if (node) nodes.push(node);
      }
      return nodes;
    }

    // The children of the editor that are not the body: the frames of header and footer, the notes, the footer layer.
    const isFrame = (el) => host.__CONSORSOFFICE_DOC_PAGE_META__.isTrailingMetaNode(el);

    const zoneOf = (root, node) => {
      for (let el = isElement(node) ? node : node?.parentNode; el && el !== root; el = el.parentNode) if (isFrame(el)) return el;
      return null;
    };

    function emptyParagraph() {
      const p = document.createElement("p");
      p.appendChild(document.createElement("br"));
      return p;
    }

    // With no caret in the editor the paste goes after the last block of the body.
    function appendPoint(root) {
      const last = Array.from(root.childNodes).filter((n) => isElement(n) && TEXT_BLOCK.test(tagOf(n)) && !zoneOf(root, n)).at(-1);
      if (last) return { node: last, offset: last.childNodes.length };
      return { node: root, offset: root.childNodes.length };
    }

    function leafBlockAt(root, node, offset) {
      let block = null;
      for (let el = isElement(node) ? node : node.parentNode; el && el !== root; el = el.parentNode) {
        if (TEXT_BLOCK.test(tagOf(el)) || CELL_TAGS.has(tagOf(el))) {
          block = el;
          break;
        }
      }
      const holder = isElement(node) ? node : node.parentNode;
      const holdsBlocks = block && Array.from(block.childNodes).some((n) => isElement(n) && TEXT_BLOCK.test(tagOf(n)) && tagOf(n) !== "DIV");
      if (block && !holdsBlocks) return { block, node, offset };
      if (holder !== root && !CELL_TAGS.has(tagOf(holder))) {
        const end = appendPoint(root);
        return end.node === root ? leafBlockAt(root, root, end.offset) : leafBlockAt(root, end.node, end.offset);
      }
      const fresh = emptyParagraph();
      const ref = node.nodeType === 3 ? node : holder.childNodes[offset] ?? null;
      holder.insertBefore(fresh, ref && ref.parentNode === holder ? ref : null);
      if (node.nodeType === 3) {
        fresh.insertBefore(node, null);
        fresh.removeChild(fresh.firstChild);
        return { block: fresh, node, offset };
      }
      return { block: fresh, node: fresh, offset: 0 };
    }

    function endPoint(block) {
      const last = block.lastChild;
      return { node: block, offset: tagOf(last) === "BR" ? block.childNodes.length - 1 : block.childNodes.length };
    }

    function placeCaretAt(node, offset) {
      const sel = env.getSelection?.();
      const range = document.createRange?.();
      if (!node || !sel || !range) return;
      range.setStart(node, offset);
      range.setEnd(node, offset);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    function structureTable(root, node) {
      if (!isElement(node) || !TABLE_STRUCTURE.has(tagOf(node))) return null;
      let table = node;
      for (let el = node.parentNode; el && el !== root; el = el.parentNode) if (tagOf(el) === "TABLE") table = el;
      return tagOf(table) === "TABLE" ? table : null;
    }

    const indexIn = (node) => Array.from(node.parentNode.childNodes).indexOf(node);

    function clampToBody(root, range) {
      const kids = Array.from(root.childNodes);
      if (kids.every(isFrame)) return false;
      const endContainer = range.endContainer ?? range.startContainer;
      if (range.startContainer === root) {
        const first = kids.slice(range.startOffset ?? 0).find((n) => !isFrame(n));
        if (first) range.setStart(root, kids.indexOf(first));
      }
      if (endContainer === root) {
        const last = kids.slice(0, range.endOffset ?? 0).findLast((n) => !isFrame(n));
        if (last) range.setEnd(root, kids.indexOf(last) + 1);
      }
      const from = structureTable(root, range.startContainer);
      const to = structureTable(root, range.endContainer ?? range.startContainer);
      if (from && from === to) return false;
      if (from) range.setStart(from.parentNode, indexIn(from));
      if (to) range.setEnd(to.parentNode, indexIn(to) + 1);
      return true;
    }

    const closestCell = (root, node) => {
      for (let el = isElement(node) ? node : node?.parentNode; el && el !== root; el = el.parentNode) if (CELL_TAGS.has(tagOf(el))) return el;
      return null;
    };
    const leafBlockOf = (root, node) => {
      for (let el = isElement(node) ? node : node?.parentNode; el && el !== root; el = el.parentNode) if (TEXT_BLOCK.test(tagOf(el))) return el;
      return null;
    };

    function deleteSelection(root, range) {
      if (!clampToBody(root, range)) return { start: { node: range.startContainer, offset: range.startOffset ?? 0 }, deleted: false };
      const endNode = range.endContainer ?? range.startContainer;
      const start = { node: range.startContainer, offset: range.startOffset ?? 0 };
      if (closestCell(root, range.startContainer) !== closestCell(root, endNode) || zoneOf(root, range.startContainer) !== zoneOf(root, endNode)) return { start, deleted: false };
      const startBlock = leafBlockOf(root, range.startContainer);
      const endBlock = leafBlockOf(root, endNode);
      range.deleteContents();
      if (startBlock && endBlock && startBlock !== endBlock && endBlock.parentNode && !startBlock.contains(endBlock) && !endBlock.contains(startBlock)) {
        while (endBlock.firstChild) startBlock.appendChild(endBlock.firstChild);
        endBlock.parentNode.removeChild(endBlock);
      }
      return { start, deleted: true };
    }

    function insertAfter(anchor, node) {
      anchor.parentNode.insertBefore(node, anchor.nextSibling);
      return node;
    }

    function cleanTail(tail) {
      tail.removeAttribute("id");
      for (const key of SPLIT_UNIQUE_DATA) delete tail.dataset[key];
      return tail;
    }

    const runChars = (runs) => (runs ?? []).reduce((sum, run) => sum + (run.text?.length ?? 0), 0);

    function caretIn(root, holder, chars) {
      const hit = R().pointAtTextOffset(root, chars, false, undefined, holder);
      return hit.node === root ? { node: holder, offset: 0 } : hit;
    }

    function insertInline(root, block, node, offset, blocks) {
      const runs = [];
      for (const item of blocks) {
        if (item.type !== "text") continue;
        if (runs.length > 0 && item.runs.length > 0) runs.push({ text: " ", fmt: {}, href: null });
        runs.push(...item.runs.filter((run) => !run.br));
      }
      if (runs.length === 0) return null;
      const tail = cleanTail(splitUpTo(block, node, offset));
      const headChars = block.textContent.length;
      appendInline(block, runs);
      while (tail.firstChild) block.appendChild(tail.firstChild);
      R().normalizeContainer(block);
      return caretIn(root, block, headChars + runChars(runs));
    }

    function tablePlace(root, block) {
      const table = grid().tableAt(root, block);
      const cell = table?.classList?.contains("doc-inline-table") ? grid().cellIn(table, block, 0) : null;
      return cell ? { table, cell } : null;
    }

    function flattenForCell(items) {
      const runs = [];
      const pictures = [];
      for (const item of items) {
        if (item.type === "image") pictures.push(item);
        else if (item.type === "text") {
          if (runs.length > 0) runs.push({ br: true });
          runs.push(...item.runs);
        }
      }
      return [{ type: "text", tag: "p", list: null, runs }, ...pictures];
    }

    function insertIntoCellText(root, located, items) {
      const { block } = located;
      const place = tablePlace(root, block);
      const lines = items[0].runs;
      if (isEmptyBlock(block)) block.replaceChildren();
      const tail = splitUpTo(block, located.node, located.offset);
      const headChars = block.textContent.length;
      appendInline(block, lines);
      let sawPicture = false;
      for (const item of items.slice(1)) {
        const img = imageElement(item, place);
        if (img) block.appendChild(img);
        sawPicture = sawPicture || Boolean(img);
      }
      while (tail.firstChild) block.appendChild(tail.firstChild);
      if (!block.firstChild) block.appendChild(document.createElement("br"));
      R().normalizeContainer(block);
      return sawPicture ? endPoint(block) : caretIn(root, block, headChars + runChars(lines));
    }

    function placeInList(block, items, place) {
      let list = block.parentNode;
      let anchor = block;
      let rest = null;
      for (const item of items) {
        let node;
        if (item.type === "text") {
          node = list ? listItemElement({ ...item, list: null, level: 0 }) : plainBlockElement(item);
        } else {
          node = item.type === "image" ? imageElement(item, place) : tableElement(item);
          if (node && list) {
            rest = list.cloneNode(false);
            while (anchor.nextSibling) rest.appendChild(anchor.nextSibling);
            anchor = list;
            list = null;
          }
        }
        if (node) anchor = insertAfter(anchor, node);
      }
      return { anchor, rest };
    }

    function attachTail(block, tail, anchor, rest, spread, needsTail) {
      if (!spread) {
        while (tail.firstChild) block.appendChild(tail.firstChild);
        return;
      }
      const keep = !isEmptyBlock(tail);
      if (rest) {
        if (keep) rest.insertBefore(tail, rest.firstChild);
        if (rest.firstChild) insertAfter(anchor, rest);
        else if (!keep) insertAfter(anchor, emptyParagraph());
      } else if (keep) {
        insertAfter(anchor, tail);
      } else if (needsTail && tagOf(block) !== "LI") {
        tail.replaceChildren(document.createElement("br"));
        insertAfter(anchor, tail);
      }
    }

    function adoptBlockLook(block, lead) {
      const heading = /^h[1-6]$/.test(lead.tag) ? document.createElement(lead.tag) : null;
      const target = heading ?? block;
      if (heading) {
        for (const key of Object.keys(block.dataset)) heading.dataset[key] = block.dataset[key];
        block.parentNode.insertBefore(heading, block);
        block.parentNode.removeChild(block);
      }
      if (lead.align && !target.style.textAlign) target.style.textAlign = lead.align;
      return target;
    }

    function insertBlocks(root, blocks, located) {
      let { block } = located;
      const place = tablePlace(root, block);
      const items = closestCell(root, block) ? flattenTables(blocks) : blocks.slice();
      if (CELL_TAGS.has(tagOf(block))) return insertIntoCellText(root, located, flattenForCell(items));
      const inList = tagOf(block) === "LI" && LIST_TAGS.has(tagOf(block.parentNode));
      const wasEmpty = isEmptyBlock(block);
      if (wasEmpty) block.replaceChildren();
      delete block.dataset.eoFrameCopy;
      const tail = cleanTail(wasEmpty ? splitUpTo(block, block, 0) : splitUpTo(block, located.node, located.offset));
      const lead = items[0]?.type === "text" && (inList || !items[0].list) ? items.shift() : null;
      if (lead && wasEmpty && tagOf(block) === "P") block = adoptBlockLook(block, lead);
      const headChars = block.textContent.length;
      if (lead) appendInline(block, lead.runs);
      const final = items.at(-1);
      const last = final?.type === "text" && (inList || (final.tag === "p" && !final.list)) ? items.pop() : null;
      let anchor = block;
      let rest = null;
      if (inList) ({ anchor, rest } = placeInList(block, items, place));
      else for (const node of blocksToNodes(items, place)) anchor = insertAfter(anchor, node);
      const spread = anchor !== block || last !== null;
      const needsTail = last !== null || tagOf(anchor) === "TABLE" || tagOf(anchor) === "IMG" || rest !== null;
      if (last) {
        if (isEmptyBlock(tail)) adoptBlockLook(tail, last);
        const first = tail.firstChild;
        for (const node of inlineNodes(last.runs)) tail.insertBefore(node, first);
      }
      attachTail(block, tail, anchor, rest, spread, needsTail);
      if (wasEmpty && !lead && (tagOf(anchor) === "UL" || tagOf(anchor) === "OL" || tagOf(anchor) === "IMG") && tagOf(block) === "P" && block.parentNode) {
        block.parentNode.removeChild(block);
      } else if (!block.firstChild) {
        block.appendChild(document.createElement("br"));
      }
      R().normalizeContainer(block);
      if (root.contains(tail)) R().normalizeContainer(tail);
      if (!spread) return caretIn(root, block, headChars + runChars(lead?.runs));
      if (last) return caretIn(root, tail, runChars(last.runs));
      if (root.contains(tail)) return { node: tail, offset: 0 };
      return endPoint(tagOf(anchor) === "UL" || tagOf(anchor) === "OL" ? anchor.lastChild : anchor);
    }

    function hasKeepableContent(el) {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) { if (/\S|\t/.test(n.nodeValue || "")) return true; continue; }
        if (n.nodeType !== 1) continue;
        const t = tagOf(n), ds = n.dataset;
        if (t === "BR" || t === "TABLE" || (t === "IMG" && ds?.eoImageId) || (t === "FIGURE" && (ds?.eoShape !== undefined || ds?.eoChart !== undefined || ds?.eoExtImgTarget !== undefined)) || (t === "SUP" && (ds?.eoNoteKind === "footnote" || ds?.eoNoteKind === "endnote"))) return true;
        if (ds && (ds.eoField || ds.eoOmml !== undefined || ds.eoForm !== undefined || ds.eoBookmarkStart !== undefined || ds.eoBookmarkEnd !== undefined || (ds.eoCommentId !== undefined && n.classList?.contains("eo-comment-point")) || ds.eoFieldCode?.startsWith("XE"))) return true;
        if (hasKeepableContent(n)) return true;
      }
      return false;
    }

    const touchedTarget = (root, node) => leafBlockOf(root, node) || (isElement(node) && LIST_TAGS.has(tagOf(node)) ? node : null);

    // Ensures at least one editable body paragraph stays in `root`, and emptied blocks keep a `<br>` for save.
    function ensureEditableBody(root, touchedBlocks) {
      for (const blk of touchedBlocks || []) {
        if (!blk || !root.contains(blk)) continue;
        if (LIST_TAGS.has(tagOf(blk))) { if (!blk.querySelector?.("li")) blk.parentNode?.removeChild(blk); }
        else if (TEXT_BLOCK.test(tagOf(blk)) && !hasKeepableContent(blk)) { blk.appendChild(document.createElement("br")); placeCaretAt(blk, 0); }
      }
      const hasBody = Array.from(root.childNodes).some((n) => !isFrame(n) && !(n.nodeType === 1 && n.classList?.contains("doc-page-layer")));
      if (hasBody) return;
      const p = document.createElement("p");
      p.appendChild(document.createElement("br"));
      const firstTrailing = Array.from(root.childNodes).find((n) => isFrame(n));
      root.insertBefore(p, firstTrailing ?? null);
      placeCaretAt(p, 0);
    }

    return {
      isFrame,
      zoneOf,
      leafBlockAt,
      placeCaretAt,
      deleteSelection,
      insertInline,
      insertBlocks,
      appendPoint,
      touchedTarget,
      ensureEditableBody,
    };
  }

  host.__CONSORSOFFICE_CREATE_DOC_PASTE_DOM__ = createDocPasteDom;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
