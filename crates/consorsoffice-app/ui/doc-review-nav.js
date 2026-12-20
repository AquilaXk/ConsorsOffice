(function (host) {
  "use strict";

  // 검토 ▸ 변경 내용: which tracked change the caret or the selection is on, and the one before and after it (`doc-notes-ui.js`
  // accepts, rejects and moves with these). A change is every `ins` and `del` of one revision id (`doc-notes.js`). The order of
  // the document is the order of `querySelectorAll`; where the caret is against an element is compared by the child
  // indexes on the way to each (no range method that a window lacks is needed).

  const REVISION_SELECTOR = "ins[data-eo-rev-id], del[data-eo-rev-id]";
  const COMMENT_SELECTOR = "span[data-eo-comment-id]";

  const indexIn = (node) => Array.prototype.indexOf.call(node.parentNode.childNodes, node);

  // The child indexes from the root of the point (`node`, `offset`): a text node's offset is its last index.
  function pathOf(node, offset = null) {
    const path = [];
    for (let cur = node; cur?.parentNode; cur = cur.parentNode) path.unshift(indexIn(cur));
    return offset === null ? path : [...path, offset];
  }

  function comparePaths(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  }

  const elementsOf = (root, selector) => Array.from(root.querySelectorAll(selector));

  const touches = (range, el) =>
    range.collapsed || typeof range.intersectsNode !== "function"
      ? el.contains(range.startContainer) || el.contains(range.endContainer)
      : range.intersectsNode(el);

  function idsAtBy(root, range, selector, key) {
    if (!range || !root.contains(range.startContainer)) return [];
    const ids = [];
    for (const el of elementsOf(root, selector)) {
      const id = el.dataset[key];
      if (id && touches(range, el) && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  function adjacentBy(root, range, dir, selector, key, allowFallback) {
    if (!root) return null;
    const all = elementsOf(root, selector);
    if (all.length === 0) return null;
    if (!range || !root.contains(range.startContainer)) {
      if (!allowFallback) return null;
      const edge = dir > 0 ? all[0] : all.at(-1);
      return edge ? all.find((el) => el.dataset[key] === edge.dataset[key]) : null;
    }
    const current = all.find((el) => el.contains(range.startContainer));
    const point = pathOf(range.startContainer, range.startOffset);
    const paths = new Map(all.map((el) => [el, pathOf(el)]));
    // A caret at (parent, i) is just before the child i: when that child is an anchor, it is the next one (equal paths).
    const after = (el) => (current ? comparePaths(paths.get(el), paths.get(current)) > 0 && el.dataset[key] !== current.dataset[key] : comparePaths(paths.get(el), point) >= 0);
    const before = (el) => (current ? comparePaths(paths.get(el), paths.get(current)) < 0 && el.dataset[key] !== current.dataset[key] : comparePaths(paths.get(el), point) < 0);
    const target = dir > 0 ? all.find(after) : all.findLast(before);
    return target ? all.find((el) => el.dataset[key] === target.dataset[key]) : null;
  }

  // The ids of the changes the selection touches, or the one the caret is in, in document order.
  const idsAt = (root, range) => idsAtBy(root, range, REVISION_SELECTOR, "eoRevId");

  // The first element of the next (`dir` 1) or the previous (`dir` -1) change from the point where the range starts, or null.
  // A caret inside a change goes on from that change, whatever the length of its pieces.
  const adjacent = (root, range, dir) => adjacentBy(root, range, dir, REVISION_SELECTOR, "eoRevId", false);

  // 검토 ▸ 메모 ▸ 삭제 · 이전 · 다음: comment anchors touched by the selection or adjacent to the caret.
  const commentIdsAt = (root, range) => idsAtBy(root, range, COMMENT_SELECTOR, "eoCommentId");
  const adjacentComment = (root, range, dir) => adjacentBy(root, range, dir, COMMENT_SELECTOR, "eoCommentId", true);

  host.__CONSORSOFFICE_DOC_REVIEW_NAV__ = { idsAt, adjacent, commentIdsAt, adjacentComment };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
