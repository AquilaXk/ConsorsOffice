import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { createRunHarness, rangeOf, p, span, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// Document hyperlinks (doc-link.js): the address policy, add / update / remove on the editor DOM, the
// dialog, and the save payload and the reopened file that carry the link.

const URL = "https://example.com/a?b=1";
const links = (h) => h.host.__CONSORSOFFICE_DOC_LINK__;
const byId = (h, id) => h.document.getElementById(id);
const linkElements = (h) => h.editor.querySelectorAll("a[data-eo-link]");
const text = (el) => el.textContent;

test("the address policy takes web and mail targets only and refuses control characters and long input", async () => {
  const h = await createRunHarness([p("x")]);
  const { normalizeUrl, MAX_URL_CHARS } = links(h);
  assert.equal(normalizeUrl("  https://example.com/a?b=1  "), URL);
  assert.equal(normalizeUrl("http://a.b"), "http://a.b");
  assert.equal(normalizeUrl("mailto:me@example.com"), "mailto:me@example.com");
  for (const bad of [
    "", "javascript:alert(1)", " JaVaScRiPt:alert(1)", "file:///etc/passwd", "data:text/html,x", "vbscript:x", "ftp://a.b", "tel:1",
    "https://", "http:///x", "https://a b", "https://a.b/\u0007", "https://a.b/\u0085", "mailto:", "example.com", "//example.com",
    "https://a.b/" + "x".repeat(MAX_URL_CHARS),
  ]) {
    assert.equal(normalizeUrl(bad), null, JSON.stringify(bad));
  }
});

test("the address policy counts characters as Unicode code points and refuses Unicode whitespace and malformed mail", async () => {
  const h = await createRunHarness([p("x")]);
  const { normalizeUrl, normalizeEmail, MAX_URL_CHARS } = links(h);
  const prefix = "https://a.b/";
  const exact = prefix + "😀".repeat(MAX_URL_CHARS - prefix.length);
  assert.equal(normalizeUrl(exact), exact, "the bound counts code points, as the engine does");
  assert.equal(normalizeUrl(exact + "😀"), null);
  for (const bad of [
    "https://a.b/\u00a0x", "https://a.b/\u2028x", "https://a.b/\u3000x", "mailto:a@b.co\u00a0x",
  ]) {
    assert.equal(normalizeUrl(bad), null, JSON.stringify(bad));
  }
  assert.equal(normalizeEmail("me@example.com"), "mailto:me@example.com");
  assert.equal(normalizeEmail("MAILTO:me@example.com"), "MAILTO:me@example.com");
  assert.equal(normalizeEmail("me@example.com\u00a0x"), null);
  assert.equal(normalizeEmail("me@example.com\u2028x"), null);
  assert.equal(normalizeEmail("javascript:alert(1)"), null);
});
test("the in-document anchor policy accepts bookmarks and heading ids only and keeps the TOC names canonical", async () => {
  const h = await createRunHarness([p("x")]);
  const { normalizeAnchor, normalizeTarget } = links(h);
  for (const ok of ["#책갈피_1", "#eo-link-12", "#top", "#_Toc12", "#_Toc4294967295"]) {
    assert.equal(normalizeAnchor(ok), ok, ok);
    assert.equal(normalizeTarget(ok), ok, ok);
  }
  for (const bad of ["#", "#1abc", "#a b", "#_Toc", "#_Toc0", "#_Toc012", "#_Toc4294967296", "#_toc1", "#a\u0007", "#" + "a".repeat(65)]) {
    assert.equal(normalizeAnchor(bad), null, JSON.stringify(bad));
  }
});

test("adding a link to part of a paragraph wraps only those characters and keeps the run formatting inside", async () => {
  const h = await createRunHarness([p("앞 ", { tag: "span", children: ["굵은 글"] }, " 뒤")]);
  const [first] = h.blocks;
  h.editor.querySelectorAll("span")[0].classList.add("eo-run");
  h.editor.querySelectorAll("span")[0].dataset.eoBold = "true";
  const run = first.childNodes[1];
  const range = rangeOf(textNodeOf(first), 1, run.childNodes[0], 2);
  const res = links(h).addLink(h.editor, range, URL);
  assert.equal(res.changed, true);
  const [a] = linkElements(h);
  assert.equal(a.getAttribute("href"), URL);
  assert.equal(text(a), " 굵은");
  assert.equal(text(first), "앞 굵은 글 뒤", "the text is unchanged");
  assert.equal(a.querySelector(".eo-run").dataset.eoBold, "true", "the bold run stays inside the link");
  assert.equal(h.editor.querySelectorAll(".eo-run").length, 2, "the unselected rest of the run keeps its own run");
});

test("a link refuses an unsafe address, a selection over two paragraphs and an overlap with another link", async () => {
  const h = await createRunHarness([p("첫째 문단"), p("둘째 문단")]);
  const [one, two] = h.blocks;
  const inFirst = rangeOf(textNodeOf(one), 0, textNodeOf(one), 2);
  assert.deepEqual(links(h).addLink(h.editor, inFirst, "javascript:alert(1)"), { changed: false, error: "허용되지 않는 주소" });
  assert.equal(linkElements(h).length, 0);
  const across = rangeOf(textNodeOf(one), 1, textNodeOf(two), 2);
  assert.equal(links(h).addLink(h.editor, across, URL).error, "한 문단 안에서 선택");
  assert.equal(links(h).addLink(h.editor, inFirst, URL).changed, true);
  const overlap = rangeOf(one.childNodes[0].childNodes[0], 1, one.childNodes[1], 2);
  assert.equal(links(h).addLink(h.editor, overlap, URL).error, "다른 링크와 겹침");
});

test("a caret inserts the label (or the address) as a new link; update changes address and label; remove keeps the text", async () => {
  const h = await createRunHarness([p("앞뒤")]);
  const [first] = h.blocks;
  const caret = rangeOf(textNodeOf(first), 1, textNodeOf(first), 1);
  const added = links(h).addLink(h.editor, caret, URL, "여기");
  assert.equal(text(first), "앞여기뒤");
  assert.equal(text(added.link), "여기");
  const updated = links(h).updateLink(h.editor, added.link, "mailto:a@b.co", "메일");
  assert.equal(updated.changed, true);
  assert.equal(added.link.getAttribute("href"), "mailto:a@b.co");
  assert.equal(text(first), "앞메일뒤");
  assert.equal(links(h).updateLink(h.editor, added.link, "javascript:x", "").error, "허용되지 않는 주소");
  assert.equal(added.link.getAttribute("href"), "mailto:a@b.co", "a refused update changes nothing");
  assert.equal(links(h).removeLink(h.editor, added.link).changed, true);
  assert.equal(linkElements(h).length, 0);
  assert.equal(text(first), "앞메일뒤");
  const bare = links(h).addLink(h.editor, rangeOf(textNodeOf(first), 0, textNodeOf(first), 0), URL);
  assert.equal(text(bare.link), URL, "no label: the address is shown");
});

test("the dialog adds, edits and removes a link, with the policy message for a bad address", async () => {
  const h = await createRunHarness([p("링크 만들기 문장")]);
  const [first] = h.blocks;
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  const dialog = byId(h, "doc-link-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-link-address").value, "");
  assert.equal(byId(h, "doc-link-label").value, "링크");
  assert.equal(byId(h, "btn-doc-link-remove").hidden, true);

  byId(h, "doc-link-address").value = "javascript:alert(1)";
  byId(h, "btn-doc-link-apply").click();
  assert.equal(byId(h, "doc-link-status").textContent, "허용되지 않는 주소");
  assert.equal(dialog.open, true);
  assert.equal(linkElements(h).length, 0);

  byId(h, "doc-link-address").value = URL;
  byId(h, "btn-doc-link-apply").click();
  assert.equal(dialog.open, false);
  assert.equal(linkElements(h).length, 1);
  assert.equal(text(first), "링크 만들기 문장");

  // Reopen from inside the link: the fields show it and the remove button is there.
  const [a] = linkElements(h);
  h.selection.addRange(rangeOf(a.childNodes[0], 1, a.childNodes[0], 1));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  assert.equal(byId(h, "doc-link-address").value, URL);
  assert.equal(byId(h, "btn-doc-link-remove").hidden, false);
  byId(h, "doc-link-address").value = "https://example.org/";
  byId(h, "doc-link-label").value = "새 이름";
  byId(h, "btn-doc-link-apply").click();
  assert.equal(a.getAttribute("href"), "https://example.org/");
  assert.equal(text(first), "새 이름 만들기 문장");

  h.selection.addRange(rangeOf(a.childNodes[0], 0, a.childNodes[0], 0));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  byId(h, "btn-doc-link-remove").click();
  assert.equal(linkElements(h).length, 0);
  assert.equal(text(first), "새 이름 만들기 문장");
});

test("the save payload carries the link of a run and drops an unsafe one", async () => {
  const h = await createRunHarness([p("앞 ")]);
  const [first] = h.blocks;
  const a = h.document.createElement("a");
  a.setAttribute("href", URL);
  a.dataset.eoLink = "1";
  a.appendChild(h.document.createTextNode("링크"));
  first.appendChild(a);
  const bad = h.document.createElement("a");
  bad.setAttribute("href", "javascript:alert(1)");
  bad.dataset.eoLink = "1";
  bad.appendChild(h.document.createTextNode("위험"));
  first.appendChild(bad);
  const payload = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const blocks = payload.collectDocBlocks(h.editor);
  const runs = blocks[0].runs;
  assert.deepEqual(runs.map((r) => [r.text, r.link]), [["앞 ", undefined], ["링크", URL], ["위험", undefined]]);
});

test("the save payload carries an anchor link and drops a malformed anchor", async () => {
  const h = await createRunHarness([p("앞 ")]);
  const [first] = h.blocks;
  const add = (href, label) => {
    const a = h.document.createElement("a");
    a.setAttribute("href", href);
    a.dataset.eoLink = "1";
    a.appendChild(h.document.createTextNode(label));
    first.appendChild(a);
  };
  add("#표지", "표지로");
  add("#1나쁨", "위험");
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.deepEqual(blocks[0].runs.map((r) => [r.text, r.link]), [["앞 ", undefined], ["표지로", "#표지"], ["위험", undefined]]);
});

test("a link to a bookmark chosen in the current-document tab saves as an anchor", async () => {
  const h = await createRunHarness([p("표지 본문")]);
  const [first] = h.blocks;
  const start = h.document.createElement("span");
  start.dataset.eoBookmarkStart = "표지";
  const end = h.document.createElement("span");
  end.dataset.eoBookmarkEnd = "표지";
  first.insertBefore(end, first.lastChild);
  first.insertBefore(start, first.firstChild);
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  byId(h, "doc-link-tab-current").click();
  const item = Array.from(byId(h, "doc-link-current-list").querySelectorAll("li")).find((li) => li.dataset.docLinkTarget === "#표지");
  assert.ok(item, "the bookmark is listed");
  item.dispatchEvent({ type: "click", target: item, bubbles: true });
  byId(h, "btn-doc-link-apply").click();
  const [a] = linkElements(h);
  assert.equal(a.getAttribute("href"), "#표지");
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.ok(blocks[0].runs.some((r) => r.text === "표지" && r.link === "#표지"));
});

test("a file opened with link runs shows them as links, an unsafe address as plain text, and saving keeps them", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  const model = { blocks: [{ type: "paragraph", runs: [{ text: "앞 " }, { text: "링크", link: URL, bold: true }, { text: "위험", link: "javascript:alert(1)" }] }] };
  await pickFile(h.document, makeFixtureFile("링크.docx", model));
  const editor = byId(h, "doc-editor");
  const anchors = editor.querySelectorAll("a[data-eo-link]");
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].getAttribute("href"), URL);
  assert.equal(anchors[0].textContent, "링크");
  assert.match(editor.textContent, /위험/);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  const linked = blocks[0].runs.filter((r) => r.link);
  assert.deepEqual(linked.map((r) => [r.text, r.link, r.bold]), [["링크", URL, true]]);
});

test("the 현재 문서 tab links bookmarks and headings, and following an internal link moves to its target or says it is gone", async () => {
  const h = await createRunHarness([p("본문")]);
  const [first] = h.blocks;
  const heading = h.document.createElement("h2");
  heading.textContent = "제목 위치";
  h.editor.appendChild(heading);
  const start = h.document.createElement("span");
  start.dataset.eoBookmarkStart = "표지";
  const end = h.document.createElement("span");
  end.dataset.eoBookmarkEnd = "표지";
  first.appendChild(start);
  first.appendChild(h.document.createTextNode("표지 글"));
  first.appendChild(end);
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  const list = byId(h, "doc-link-current-list");
  byId(h, "doc-link-tab-current").click();
  const items = Array.from(list.querySelectorAll("li"));
  assert.ok(items.some((li) => li.textContent === "표지" && li.dataset.docLinkTarget === "#표지"));
  assert.ok(items.some((li) => li.textContent === "제목 위치" && li.dataset.docLinkTarget === "#" + heading.id));
  assert.match(heading.id, /^eo-link-\d+$/);
  const bookmarkItem = items.find((li) => li.dataset.docLinkTarget === "#표지");
  bookmarkItem.dispatchEvent({ type: "click", target: bookmarkItem, bubbles: true });
  h.userClick(byId(h, "btn-doc-link-apply"));
  await flushAsyncTurns(10);
  const [anchor] = linkElements(h);
  assert.equal(anchor.getAttribute("href"), "#표지");
  assert.equal(text(anchor), "본문");
  const scrolled = [];
  start.scrollIntoView = () => scrolled.push("표지");
  heading.scrollIntoView = () => scrolled.push("제목 위치");
  const api = links(h);
  assert.equal(api.followAnchor(h.editor, "#표지"), true);
  assert.equal(api.followAnchor(h.editor, "#" + heading.id), true);
  assert.deepEqual(scrolled, ["표지", "제목 위치"]);
  assert.equal(api.followAnchor(h.editor, "#사라진책갈피"), false, "a missing target is refused");
  assert.equal(api.followAnchor(h.editor, "https://example.com/"), false, "only internal anchors are followed");
  // Editing the link to the heading keeps the label and changes only the target.
  h.selection.addRange(rangeOf(anchor.childNodes[0], 1, anchor.childNodes[0], 1));
  h.userClick(h.document.querySelector('[data-studio-cmd="insert-link"]'));
  await flushAsyncTurns(30);
  assert.equal(byId(h, "doc-link-tab-current").getAttribute("aria-selected"), "true");
  const headingItem = Array.from(list.querySelectorAll("li")).find((li) => li.dataset.docLinkTarget === "#" + heading.id);
  headingItem.dispatchEvent({ type: "click", target: headingItem, bubbles: true });
  h.userClick(byId(h, "btn-doc-link-apply"));
  await flushAsyncTurns(10);
  assert.equal(anchor.getAttribute("href"), "#" + heading.id);
  assert.equal(text(anchor), "본문");
});

test("the link context menu opens external links through the shell bridge and follows or copies internal anchors", async () => {
  const h = await createRunHarness([p("본문")]);
  const doc = h.document;
  const editor = h.editor;
  const menu = byId(h, "doc-context-menu");
  const opened = [];
  const copied = [];
  h.host.navigator = { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } };
  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = { isAvailable: () => true, openLink: async (url) => { opened.push(url); } };
  const dispatch = (target) => target.dispatchEvent({
    type: "contextmenu", target, clientX: 120, clientY: 140, bubbles: true, cancelable: true,
  }) === false;
  const item = (label) => {
    const row = Array.from(menu.querySelectorAll(":scope > .md-item")).find(
      (el) => el.querySelector(":scope > .md-label")?.textContent?.trim() === label,
    );
    assert.ok(row, label);
    return row;
  };
  const feedback = () => byId(h, "status-command-feedback").textContent;

  const paragraph = editor.firstChild;
  const external = doc.createElement("a");
  external.dataset.eoLink = "1";
  external.setAttribute("href", URL);
  external.textContent = "바깥";
  paragraph.replaceChildren(external);
  assert.equal(dispatch(external), true);
  assert.equal(item("링크 열기").getAttribute("aria-disabled"), null);
  h.userClick(item("링크 열기"));
  await flushAsyncTurns(6);
  assert.deepEqual(opened, [URL], "the shell command opens the address, not the webview");
  assert.equal(feedback(), "링크 열기: " + URL);

  const heading = doc.createElement("h2");
  heading.id = "eo-link-7";
  heading.textContent = "대상";
  editor.appendChild(heading);
  const scrolled = [];
  heading.scrollIntoView = () => scrolled.push("대상");
  const internal = doc.createElement("a");
  internal.dataset.eoLink = "1";
  internal.setAttribute("href", "#eo-link-7");
  internal.textContent = "안쪽";
  paragraph.replaceChildren(internal);
  assert.equal(dispatch(internal), true);
  assert.equal(item("링크 열기").getAttribute("aria-disabled"), null, "an internal anchor can be followed");
  h.userClick(item("링크 열기"));
  await flushAsyncTurns(4);
  assert.deepEqual(scrolled, ["대상"]);
  assert.deepEqual(opened, [URL], "an internal anchor is not handed to the shell");
  assert.equal(dispatch(internal), true);
  h.userClick(item("링크 주소 복사"));
  await flushAsyncTurns(4);
  assert.deepEqual(copied, ["#eo-link-7"]);

  internal.setAttribute("href", "#없는대상");
  assert.equal(dispatch(internal), true);
  h.userClick(item("링크 열기"));
  await flushAsyncTurns(4);
  assert.equal(feedback(), "연결 대상 없음");
  assert.deepEqual(scrolled, ["대상"]);

  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = { isAvailable: () => true, openLink: async () => { throw new Error("거부"); } };
  external.setAttribute("href", URL);
  paragraph.replaceChildren(external);
  assert.equal(dispatch(external), true);
  h.userClick(item("링크 열기"));
  await flushAsyncTurns(6);
  assert.equal(feedback(), "웹 주소를 열지 못했습니다: 거부");
});

test("hyperlink parity rows name existing UI modules and policy decisions", () => {
  const root = fileURLToPath(new globalThis.URL("../", import.meta.url));
  const repo = (rel) => readText(path.join(root, rel));
  const rows = [
    ["docs/parity/doc.md", "| 삽입 ▸ 링크 | 링크 | 링크 |"],
    ["docs/parity/sheet.md", "| 삽입 ▸ 링크 | 링크 | 링크 |"],
    ["docs/parity/slide.md", "| 삽입 ▸ 링크 | 링크 | 링크 |"],
    ["docs/parity/slide.md", "| 삽입 ▸ 링크 | 실행(동작) ▸ 하이퍼링크 |"],
    ["docs/parity/hwp.md", "| 입력 | 하이퍼링크 |"],
    ["docs/parity/pages.md", "| 삽입 | 링크 | 링크 |"],
  ];
  const policy = repo("docs/policy-decisions.md");
  const decisions = new Set(Array.from(policy.matchAll(/^## PD-(\d+)/gm), (m) => m[1]));
  for (const [file, prefix] of rows) {
    const row = repo(file).split(/\r?\n/).find((line) => line.startsWith(prefix));
    assert.ok(row, `${file}: ${prefix}`);
    for (const [, module] of row.matchAll(/ui\/([\w.-]+)/g)) {
      assert.equal(fs.existsSync(path.join(root, "crates/consorsoffice-app/ui", module)), true, `${file}: missing ${module}`);
    }
    for (const [, number] of row.matchAll(/PD-(\d+)/g)) {
      assert.equal(decisions.has(number), true, `${file}: PD-${number} is missing from policy-decisions.md`);
    }
  }
  for (const number of ["192", "218", "582", "440", "492", "608"]) assert.equal(decisions.has(number), true, `PD-${number}`);
});
test("an opened document renders and re-saves an internal anchor link in body text and a table cell", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  const model = {
    blocks: [
      { type: "paragraph", runs: [{ text: "링크", link: "#표지" }, { text: "위험", link: "#1나쁨" }] },
      { type: "table", rows: [[{ text: "셀링크" }]], links: [{ row: 0, col: 0, start: 0, end: 9, url: "#표지" }] },
    ],
  };
  await pickFile(h.document, makeFixtureFile("앵커.docx", model));
  const editor = byId(h, "doc-editor");
  const anchors = editor.querySelectorAll("a[data-eo-link]");
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].getAttribute("href"), "#표지");
  assert.equal(anchors[1].getAttribute("href"), "#표지");
  assert.equal(anchors[1].textContent, "셀링크");
  assert.match(editor.textContent, /위험/);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  assert.equal(blocks[0].runs.find((r) => r.text === "링크")?.link, "#표지");
  assert.equal(blocks[1].links?.[0]?.url, "#표지");
});

test("Ctrl+K and Cmd+K open the link dialog on the selected text of the document window; Ctrl+/ stays the command search", async () => {
  const h = await createRunHarness([p("링크 만들기 문장")]);
  const [first] = h.blocks;
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  const dialog = byId(h, "doc-link-dialog");
  const press = h.sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true });
  assert.equal(press.defaultPrevented, true);
  await flushAsyncTurns(30);
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-link-label").value, "링크");
  dialog.close();
  h.document.activeElement?.blur?.();
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  h.sandbox.dispatchWindowKeydown({ key: "k", metaKey: true });
  await flushAsyncTurns(30);
  assert.equal(dialog.open, true, "Cmd+K on macOS");
  dialog.close();
  assert.equal(h.sandbox.dispatchWindowKeydown({ key: "/", ctrlKey: true }).defaultPrevented, true);
  assert.equal(byId(h, "cmd-palette-modal").open, true);
});
