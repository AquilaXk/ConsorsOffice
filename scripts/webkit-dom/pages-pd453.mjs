import assert from "node:assert/strict";

// The Pages window steps of PD-453 in a real WebKit: 섹션 나누기 on the real caret, 페이지 썸네일 beside the real page layout,
// 마스크 해제 and 원본 크기 on a real picture, and 템플릿으로 별도 저장 as a .dotx file the engine reads back with its formats.

const EDITOR = "#doc-editor";
const menu = (page, cmd) => page.evaluate((name) => document.querySelector(`.md-item[data-studio-menu-cmd="${name}"]`).click(), cmd);

async function asPagesWindow(page) {
  await page.evaluate(() => {
    document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
    window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  });
  await page.waitForSelector('#app[data-doc-flavor="pages"]');
}

async function fill(page, texts) {
  await page.evaluate((lines) => {
    document.getElementById("doc-editor").replaceChildren(
      ...lines.map((text, i) => {
        const p = document.createElement("p");
        p.textContent = text;
        if (i > 0) p.dataset.eoBreak = "page";
        return p;
      })
    );
  }, texts);
}

// A real PNG of the given size, made by the page's own canvas, inserted as a picture and selected.
async function insertPicture(page, width, height) {
  await page.click(`${EDITOR} p`);
  await page.evaluate(async ([w, h]) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").fillRect(0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    window.__CONSORSOFFICE_DOC_IMAGE_API__.insertImageBytes(new Uint8Array(await blob.arrayBuffer()), "표본.png");
  }, [width, height]);
  await page.waitForSelector(`${EDITOR} img.doc-inline-image`);
  await page.click(`${EDITOR} img.doc-inline-image`);
}

export const pagesPd453Steps = [
  ["Pages 섹션 나누기 splits the paragraph at the real caret and ends the section there", async (page) => {
    await asPagesWindow(page);
    await fill(page, ["앞뒤 본문"]);
    await page.click(`${EDITOR} p`);
    await page.evaluate(() => {
      const text = document.querySelector("#doc-editor p").firstChild;
      getSelection().setBaseAndExtent(text, 2, text, 2);
    });
    await menu(page, "section-break-next-page");
    const marked = await page.$$eval(`${EDITOR} > p[data-eo-section-break]`, (nodes) => nodes.map((p) => [p.dataset.eoSectionBreak, p.textContent]));
    assert.deepEqual(marked, [["nextPage", "앞뒤"]]);
    assert.equal(await page.$$eval(`${EDITOR} > p`, (nodes) => nodes.length), 2);
  }],

  ["Pages 페이지 썸네일 shows a card per page at the left, and a click goes to the page", async (page) => {
    await asPagesWindow(page);
    await fill(page, ["첫 쪽 글", "둘째 쪽 글", "셋째 쪽 글"]);
    await menu(page, "view-page-thumbnails");
    await page.waitForFunction(() => document.querySelectorAll("#pages-thumbs-list .pages-thumb").length === 3);
    const texts = await page.$$eval("#pages-thumbs-list .pages-thumb-sheet .eo-print-doc-page .eo-print-unit", (nodes) => nodes.map((n) => n.textContent));
    assert.deepEqual(texts, ["첫 쪽 글", "둘째 쪽 글", "셋째 쪽 글"], "each card holds the render of its page");
    // The box and the page inside it, as the browser laid them out (the wait is for that layout, not for the cards).
    const measure = () =>
      page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { sheet: rect("#pages-thumbs-list .pages-thumb-sheet"), paper: rect("#pages-thumbs-list .eo-print-doc-page") };
      });
    await page.waitForFunction(() => document.querySelector("#pages-thumbs-list .eo-print-doc-page").getBoundingClientRect().width < 200, null, { timeout: 10000 });
    const { sheet, paper } = await measure();
    assert.ok(sheet.width > 90 && sheet.width < 130 && sheet.height > sheet.width, `a page shrunk to the column, taller than wide (${sheet.width}x${sheet.height})`);
    assert.ok(Math.abs(paper.width - 112) < 2 && Math.abs(paper.height - 112 * (1123 / 794)) < 3, `the render itself is scaled to the box (${paper.width}x${paper.height})`);
    assert.equal(await page.$eval("#pages-thumbs-list .eo-print-doc-page", (el) => el.hasAttribute("inert")), true);
    const boxes = () =>
      page.evaluate(() => {
        const box = (selector) => {
          const el = document.querySelector(selector);
          const r = el.getBoundingClientRect().toJSON();
          return { ...r, display: getComputedStyle(el).display };
        };
        return {
          rulerShown: document.getElementById("app").dataset.docRuler !== "hidden",
          pane: box("#pages-thumbs"),
          editor: box("#doc-editor"),
          scroll: box(".doc-scroll-container"),
          ruler: box("#h-ruler"),
        };
      });
    // PD-515: the ruler starts hidden, so the hidden state is about the thumbnails column and the page beside it.
    const hidden = await boxes();
    assert.equal(hidden.rulerShown, false, "the DOC ruler starts hidden");
    assert.equal(hidden.ruler.display, "none", "a hidden ruler has no layout box");
    assert.ok(hidden.pane.width > 100 && hidden.pane.width < 200, `the column is about 148 px wide (${hidden.pane.width})`);
    assert.ok(Math.abs(hidden.scroll.left - hidden.pane.right) <= 1, `the page column starts right beside the thumbnails (${hidden.scroll.left} vs ${hidden.pane.right})`);
    assert.ok(hidden.editor.left >= hidden.pane.right - 1, "the page starts right of the column");
    // Turning the ruler on keeps it right of the thumbnails column, aligned with the page column.
    await page.evaluate(() => document.getElementById("btn-doc-status-ruler").click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docRuler !== "hidden");
    await page.waitForFunction(() => getComputedStyle(document.getElementById("h-ruler")).display !== "none");
    const shown = await boxes();
    assert.equal(shown.rulerShown, true, "the ruler appears when toggled on");
    assert.equal(shown.ruler.display, "block", "the ruler is laid out");
    assert.ok(shown.ruler.left >= shown.pane.right - 1, "the ruler starts right of the column");
    assert.ok(Math.abs(shown.ruler.left - shown.scroll.left) <= 1, `the ruler shares the page column's left edge (${shown.ruler.left} vs ${shown.scroll.left})`);
    assert.ok(shown.scroll.top >= shown.ruler.bottom - 1, "the page starts below the ruler");
    assert.ok(shown.editor.left >= shown.pane.right - 1, "the page stays right of the column");
    await page.click("#pages-thumbs-list .pages-thumb:nth-child(3)");
    await page.waitForFunction(() => document.querySelector('#pages-thumbs-list .pages-thumb[aria-current="page"]')?.dataset.page);
    await page.click("#btn-pages-thumbs-close");
    assert.equal(await page.$eval("#pages-thumbs", (el) => el.hidden), true);
  }],

  ["Pages 마스크 해제 and 원본 크기 work on a real picture", async (page) => {
    await asPagesWindow(page);
    await fill(page, ["본문"]);
    await insertPicture(page, 120, 60);
    const img = `${EDITOR} img.doc-inline-image`;
    await page.evaluate((selector) => {
      const el = document.querySelector(selector);
      const model = window.__CONSORSOFFICE_DOC_WORD_MODEL__;
      window.__CONSORSOFFICE_DOC_WORD_IMAGE__.applyLayout(el, { ...model.imageLayoutOf(el), crop: { left: 10000, top: 0, right: 20000, bottom: 5000 } });
      el.dataset.eoImageWidthEmu = String(10 * 9525);
      el.style.width = "10px";
    }, img);
    await menu(page, "image-mask-remove");
    assert.equal(await page.$eval(img, (el) => el.dataset.eoImageCrop ?? null), null, "the mask is off");
    assert.equal(await page.$eval(img, (el) => el.style.clipPath), "", "the picture shows whole again");
    await menu(page, "image-original-size");
    assert.equal(await page.$eval(img, (el) => el.dataset.eoImageWidthEmu), String(120 * 9525));
    assert.equal(await page.$eval(img, (el) => el.style.width), "120px");
  }],

  ["Pages 페이지 썸네일: the real render of 60 and of 520 pages, at most 500 drawn", async (page) => {
    await asPagesWindow(page);
    const timed = async (count) => {
      await fill(page, Array.from({ length: count }, (_, i) => `쪽 ${i + 1} 본문 ${"가나다라 마바사 ".repeat(150)}`));
      await page.evaluate(() => window.__CONSORSOFFICE_DOC_PAGES__.layoutNow());
      const started = Date.now();
      await menu(page, "view-page-thumbnails");
      const want = Math.min(count, 500);
      await page.waitForFunction((n) => document.querySelectorAll("#pages-thumbs-list .pages-thumb").length === n, want, { timeout: 120000 });
      const drawn = await page.$$eval("#pages-thumbs-list .pages-thumb", (els) => els.length);
      const ms = Date.now() - started;
      const note = await page.$eval("#pages-thumbs-note", (el) => (el.hidden ? "" : el.textContent));
      await page.click("#btn-pages-thumbs-close");
      return { ms, note, drawn };
    };
    const small = await timed(60);
    const large = await timed(520);
    console.log(`     페이지 썸네일 time: 60쪽 ${small.ms} ms, 520쪽(500쪽 그림) ${large.ms} ms`);
    assert.equal(small.drawn, 60);
    assert.equal(large.drawn, 500, "at most 500 pages are drawn");
    assert.equal(small.note, "");
    assert.equal(large.note, "처음 500쪽만 표시합니다 (전체 520쪽)");
  }],

  ["Pages 템플릿으로 별도 저장 writes the whole document as a .template the engine reads back with its formats", async (page) => {
    await asPagesWindow(page);
    await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      const title = document.createElement("p");
      const bold = document.createElement("strong");
      bold.textContent = "굵은 제목";
      title.append(bold, " 이어지는 글");
      const table = document.createElement("table");
      table.className = "doc-inline-table";
      const row = document.createElement("tr");
      for (const text of ["가", "나"]) {
        const cell = document.createElement("td");
        cell.textContent = text;
        row.append(cell);
      }
      const body = document.createElement("tbody");
      body.append(row);
      table.append(body);
      editor.replaceChildren(title, table);
    });
    await menu(page, "pages-template-save");
    await page.waitForSelector("#pages-template-dialog[open]");
    // WebKit 2215 drops Input.insertText if page.fill runs before the newly promoted modal dialog paints;
    // clicking the input waits for top-layer hit-test stability before filling.
    await page.click("#pages-template-name");
    await page.fill("#pages-template-name", "../WebKit 표본.template");
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), page.click("#btn-pages-template-file")]);
    assert.equal(download.suggestedFilename().normalize("NFC"), "WebKit 표본.template", "the name is cleaned and the extension is not doubled");
    const bytes = await (async () => {
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      return Buffer.concat(chunks);
    })();
    assert.equal(bytes.subarray(0, 2).toString("latin1"), "PK", "a package");
    const opened = await page.evaluate(async (b64) => {
      const response = await fetch("/api/ipc", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ConsorsOffice-Ipc": "1" },
        body: JSON.stringify({ command: "convert_document_format", payload: JSON.stringify({ action: "decode", fileName: "x.template", sourceBase64: b64 }) }),
      });
      if (!response.ok) throw new Error("ipc " + response.status + " " + (await response.text()));
      return JSON.stringify(await response.json());
    }, bytes.toString("base64"));
    assert.match(opened, /굵은 제목/);
    assert.match(opened, /이어지는 글/);
    assert.match(opened, /"bold":\s*true/, "the run format is kept");
    assert.match(opened, /나/, "the table is kept");
  }],

  ["Pages 페이지 썸네일 waits for the typing to stop: no redraw while keys come, one after (300 pages)", async (page) => {
    await asPagesWindow(page);
    await fill(page, Array.from({ length: 300 }, (_, i) => `쪽 ${i + 1} 본문 ${"가나다라 마바사 ".repeat(150)}`));
    await page.evaluate(() => window.__CONSORSOFFICE_DOC_PAGES__.layoutNow());
    await menu(page, "view-page-thumbnails");
    await page.waitForFunction(() => document.querySelectorAll("#pages-thumbs-list .pages-thumb").length === 300, null, { timeout: 60000 });
    // Counts the redraws and the time they take from here on.
    await page.evaluate(() => {
      const print = window.__CONSORSOFFICE_OFFICE_PRINT__;
      const build = print.buildPreview.bind(print);
      window.__thumbBuilds = { count: 0, ms: 0 };
      print.buildPreview = async () => {
        const started = performance.now();
        const built = await build();
        window.__thumbBuilds.count += 1;
        window.__thumbBuilds.ms += performance.now() - started;
        return built;
      };
    });
    await page.click(`${EDITOR} p`);
    const presses = [];
    for (let i = 0; i < 30; i += 1) {
      const started = Date.now();
      await page.keyboard.press("a");
      presses.push(Date.now() - started);
      await page.waitForTimeout(100);
    }
    const during = await page.evaluate(() => ({ ...window.__thumbBuilds }));
    await page.waitForFunction(() => window.__thumbBuilds.count >= 1, null, { timeout: 20000 });
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => ({ ...window.__thumbBuilds }));
    const sorted = [...presses].sort((a, b) => a - b);
    console.log(
      `     썸네일 갱신(300쪽, 30자를 100ms 간격으로 입력): 입력 중 다시 그린 횟수 ${during.count}, 다 친 뒤 합계 ${after.count}회 ${Math.round(after.ms)} ms, ` +
        `키 하나 처리 중앙값 ${sorted[15]} ms, 최대 ${sorted[29]} ms`
    );
    assert.equal(during.count, 0, "no redraw while the keys come");
    assert.equal(after.count, 1, "one redraw after the typing stopped");
  }],

  ["Pages 페이지 썸네일 Alt+ArrowUp reorder keeps 3 pages across explicit page breaks (PD-477)", async (page) => {
    await asPagesWindow(page);
    await fill(page, ["첫째 쪽", "둘째 쪽", "셋째 쪽"]);
    await page.evaluate(() => window.__CONSORSOFFICE_DOC_PAGES__.layoutNow());
    await menu(page, "view-page-thumbnails");
    await page.waitForFunction(() => document.querySelectorAll("#pages-thumbs-list .pages-thumb").length === 3);
    await page.focus("#pages-thumbs-list .pages-thumb:nth-child(2)");
    await page.keyboard.press("Alt+ArrowUp");
    await page.waitForFunction(() => [...document.querySelectorAll("#doc-editor > p")].map((p) => p.textContent).join("|") === "둘째 쪽|첫째 쪽|셋째 쪽");
    await page.waitForFunction(() => document.querySelectorAll("#pages-thumbs-list .pages-thumb").length === 3);
    await page.waitForFunction(() => document.activeElement?.dataset?.page === "1");
    const after = await page.evaluate(() => ({
      pages: window.__CONSORSOFFICE_DOC_PAGES__.pageCount(),
      blocks: [...document.querySelectorAll("#doc-editor > p")].map((p) => [p.textContent, p.dataset.eoBreak || ""]),
      focusedPage: document.activeElement?.dataset?.page || "",
    }));
    assert.equal(after.pages, 3, "explicit page breaks transfer so 3 pages stay 3 pages");
    assert.deepEqual(after.blocks, [["둘째 쪽", ""], ["첫째 쪽", "page"], ["셋째 쪽", "page"]]);
    assert.equal(after.focusedPage, "1", "Alt+ArrowUp must restore focus to the moved target card (toPage=1)");
    await page.click("#btn-pages-thumbs-close");
  }],
];
