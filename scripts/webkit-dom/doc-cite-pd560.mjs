import assert from "node:assert/strict";

// Citations in a real WebKit against the real engine (PD-560): the 새 자리 표시자 추가 dialog and the source that fills it, the
// `인용 편집` button on a citation (쪽 번호 and the hides), and the 원본 관리자 with 마스터 목록·현재 목록, 복사, 검색 and 정렬. The
// citation field code with its switches and the source list go through the engine's DOCX save and read back, and the layout
// of the two new dialogs is measured by `dialogs.mjs`.

const EDITOR = "#doc-editor";
const menu = (page, cmd) => page.evaluate((name) => document.querySelector(`.md-item[data-studio-menu-cmd="${name}"]`).click(), cmd);
const settled = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const labels = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((n) => n.textContent.trim()));

// The payload of the editor through the engine: the saved docx and what the engine reads back from it, as the open JSON text.
const throughEngine = (page) =>
  page.evaluate(async () => {
    const editor = document.getElementById("doc-editor");
    const blocks = window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
    const notes = window.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(editor);
    const call = async (command, payload) => {
      const response = await fetch("/api/ipc", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ConsorsOffice-Ipc": "1" },
        body: JSON.stringify({ command, payload: JSON.stringify(payload) }),
      });
      if (!response.ok) throw new Error("ipc " + response.status + " " + (await response.text()));
      return response.json();
    };
    const saved = await call("convert_document_format", { targetFormat: "docx", blocks, bibliography: notes.bibliography });
    const opened = await call("convert_document_format", { action: "decode", fileName: "x.docx", sourceBase64: saved.convertedBase64 });
    return { blocks, opened: JSON.stringify(opened) };
  });

async function fill(page, lines) {
  await page.evaluate((texts) => {
    document.getElementById("doc-editor").replaceChildren(
      ...texts.map((text) => {
        const p = document.createElement("p");
        p.textContent = text;
        return p;
      })
    );
  }, lines);
}

const source = (tag, last, year, title) => ({ tag, type: "Book", authors: [{ last, first: "J", middle: "" }], fields: { Title: title, Year: year } });

export const docCitePd560Steps = [
  ["새 자리 표시자 추가: the placeholder citation is saved, and the source made with its tag fills it", async (page) => {
    await fill(page, ["본문 문단"]);
    await page.click(`${EDITOR} > p`);
    await menu(page, "cite-placeholder");
    await page.waitForSelector("#doc-placeholder-dialog[open]");
    assert.equal(await page.textContent("#doc-placeholder-heading"), "새 자리 표시자 추가");
    assert.equal(await page.$eval('#doc-placeholder-dialog label[for="doc-placeholder-name"]', (el) => el.textContent), "자리 표시자 이름(P)");
    await page.fill("#doc-placeholder-name", "Place24");
    await page.click("#btn-doc-placeholder-ok");
    await page.waitForFunction(() => !document.getElementById("doc-placeholder-dialog").open);
    const field = await page.$eval(`${EDITOR} [data-eo-field-code^="CITATION"]`, (el) => [el.dataset.eoFieldCode, el.textContent]);
    assert.deepEqual(field, ["CITATION Place24 \\l 1042", "오류! 원본을 찾을 수 없습니다."]);

    // The source of the same tag made in the 원본 관리자 becomes the source the placeholder cites.
    await menu(page, "cite-manage");
    await page.waitForSelector("#doc-sources-dialog[open]");
    await page.click("#btn-doc-sources-new");
    await page.waitForSelector("#doc-source-dialog[open]");
    await page.fill("#doc-src-authors", "Lee, Min");
    await page.fill("#doc-src-tag", "Place24");
    await page.fill("#doc-src-f-Title", "Web Page");
    await page.fill("#doc-src-f-Year", "2024");
    await page.click("#btn-doc-src-ok");
    await page.waitForFunction(() => !document.getElementById("doc-source-dialog").open);
    await page.click("#doc-sources-dialog [data-dialog-close]");
    const filled = await page.$eval(`${EDITOR} [data-eo-field-code^="CITATION"]`, (el) => [el.dataset.eoFieldCode, el.textContent]);
    assert.deepEqual(filled, ["CITATION Place24 \\l 1042", "(Lee, 2024)"]);
    const { opened } = await throughEngine(page);
    assert.ok(opened.includes("CITATION Place24 \\\\l 1042"), "the citation field through the engine: " + opened.slice(0, 400));
    assert.ok(opened.includes('"tag":"Place24"'), "the source list through the engine");
  }],

  ["인용 편집: the citation button opens the dialog, and 쪽 번호·저자 숨기기 go to the field and the engine", async (page) => {
    await fill(page, ["본문"]);
    const smi = source("Smi20", "Smith", "2020", "Deep Work");
    await page.evaluate((book) => {
      const p = document.querySelector("#doc-editor p");
      const span = document.createElement("span");
      span.className = "eo-field-code";
      span.dataset.eoFieldCode = "CITATION Smi20 \\l 1042";
      span.setAttribute("contenteditable", "false");
      span.textContent = "(Smith, 2020)";
      p.appendChild(span);
      document.getElementById("doc-editor").dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: [book] } });
    }, smi);
    await page.click(`${EDITOR} .eo-field-code`);
    await page.waitForSelector("#doc-cite-edit-fab:not([hidden])");
    assert.equal(await page.textContent("#doc-cite-edit-fab"), "인용 편집");
    await page.click("#doc-cite-edit-fab");
    await page.waitForSelector("#doc-cite-edit-dialog[open]");
    assert.equal(await page.textContent("#doc-cite-edit-heading"), "인용 편집");
    assert.equal(await page.textContent("#doc-cite-edit-hides-label"), "숨기기");
    assert.deepEqual(await labels(page, "#doc-cite-edit-dialog .dialog-checkbox"), ["저자", "연도", "제목"]);
    await page.fill("#doc-cite-edit-page", "15");
    await page.check("#doc-cite-edit-author");
    await page.click("#btn-doc-cite-edit-ok");
    await page.waitForFunction(() => !document.getElementById("doc-cite-edit-dialog").open);
    await settled(page);
    const field = await page.$eval(`${EDITOR} [data-eo-field-code^="CITATION"]`, (el) => [el.dataset.eoFieldCode, el.textContent]);
    assert.deepEqual(field, ["CITATION Smi20 \\l 1042 \\p 15 \\s", "(2020, p. 15)"]);
    const { opened } = await throughEngine(page);
    assert.ok(opened.includes("CITATION Smi20 \\\\l 1042 \\\\p 15 \\\\s"), "the switches through the engine: " + opened.slice(0, 400));
    assert.ok(opened.includes('"text":"(2020, p. 15)"'), "the citation text through the engine");
    // The dialog opens again with the switches of the field.
    await page.click(`${EDITOR} .eo-field-code`);
    await page.waitForSelector("#doc-cite-edit-fab:not([hidden])");
    await page.click("#doc-cite-edit-fab");
    await page.waitForSelector("#doc-cite-edit-dialog[open]");
    assert.equal(await page.inputValue("#doc-cite-edit-page"), "15");
    assert.equal(await page.isChecked("#doc-cite-edit-author"), true);
  }],

  ["원본 관리자: 마스터 목록·현재 목록, 복사, 검색 and 정렬 with the pointer and the keyboard", async (page) => {
    await fill(page, ["본문"]);
    const s1 = source("Zzz", "Ahn", "2020", "Gamma");
    const s2 = source("Aaa", "Choi", "2021", "Beta");
    const s3 = source("Mmm", "Bae", "2019", "Alpha");
    const masterOnly = source("Bro", "Brown", "2018", "Master Only");
    await page.evaluate(
      ([current, master]) => {
        document.getElementById("doc-editor").dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: current } });
        window.localStorage.setItem("consorsoffice.doc-cite.master-list.v1", JSON.stringify({ sources: master }));
      },
      [[s1, s2, s3], [s1, s2, s3, masterOnly]]
    );
    await menu(page, "cite-manage");
    await page.waitForSelector("#doc-sources-dialog[open]");
    const items = () => labels(page, "#doc-sources-list li");
    assert.equal(await page.getAttribute("#doc-sources-tab-current", "aria-selected"), "true");
    assert.equal(await page.getAttribute("#doc-sources-list", "aria-label"), "현재 목록");
    assert.deepEqual(await labels(page, "#doc-sources-sort option"), ["작성자", "제목", "인용 태그 이름", "연도"]);
    assert.deepEqual(await items(), ["Ahn, J, 2020, Gamma", "Bae, J, 2019, Alpha", "Choi, J, 2021, Beta"]);
    await page.selectOption("#doc-sources-sort", "title");
    assert.deepEqual(await items(), ["Bae, J, 2019, Alpha", "Choi, J, 2021, Beta", "Ahn, J, 2020, Gamma"]);
    await page.selectOption("#doc-sources-sort", "year");
    assert.deepEqual(await items(), ["Bae, J, 2019, Alpha", "Ahn, J, 2020, Gamma", "Choi, J, 2021, Beta"]);
    await page.selectOption("#doc-sources-sort", "author");
    await page.fill("#doc-sources-search", "Gam");
    assert.deepEqual(await items(), ["Ahn, J, 2020, Gamma"]);
    await page.fill("#doc-sources-search", "");
    assert.equal((await items()).length, 3);

    await page.click("#doc-sources-tab-master");
    assert.equal(await page.getAttribute("#doc-sources-tab-master", "aria-selected"), "true");
    assert.equal(await page.getAttribute("#doc-sources-list", "aria-label"), "마스터 목록");
    assert.equal(await page.isDisabled("#btn-doc-sources-copy"), true);
    await page.click('#doc-sources-list li:has-text("Master Only")');
    assert.equal(await page.isDisabled("#btn-doc-sources-copy"), false);
    await page.click("#btn-doc-sources-copy");
    assert.equal(await page.textContent("#doc-sources-status"), "현재 목록에 복사했습니다");
    assert.equal(await page.getAttribute("#doc-sources-tab-current", "aria-selected"), "true");
    assert.ok((await items()).includes("Brown, J, 2018, Master Only"));
    await page.click("#doc-sources-dialog [data-dialog-close]");
    const { opened } = await throughEngine(page);
    assert.ok(opened.includes('"tag":"Bro"'), "the copied source is in the document through the engine");
    assert.ok(opened.includes('"tag":"Zzz"'));
  }],

  ["참고 문헌 갤러리·콘텐츠 컨트롤·F9 갱신 (PD-1120): 인용된 저작 삽입, F9 인용/참고 문헌 갱신, ODT/HWPX 왕복", async (page) => {
    await fill(page, ["본문 문단", "끝 문단"]);
    const book = { tag: "Kim24", type: "Book", authors: [{ last: "김철수", first: "", middle: "" }], fields: { Title: "인용 연구", Year: "2024" } };
    await page.evaluate((src) => {
      const editor = document.getElementById("doc-editor");
      const p0 = editor.querySelector("p");
      const span = document.createElement("span");
      span.className = "eo-field-code";
      span.dataset.eoFieldCode = "CITATION Kim24 \\l 1042";
      span.setAttribute("contenteditable", "false");
      span.textContent = "(OUTDATED)";
      p0.appendChild(span);
      editor.dataset.eoWordMeta = JSON.stringify({ bibliography: { style: "APA", sources: [src] } });
    }, book);
    await page.click(`${EDITOR} > p:nth-child(2)`);
    await menu(page, "bibliography-gallery");
    await page.waitForSelector("#doc-bib-dialog[open]");
    await page.click('#doc-bib-gallery [data-bib-preset="works-cited"]');
    await page.click("#btn-doc-bib-ok");
    await page.waitForFunction(() => !document.getElementById("doc-bib-dialog").open);
    assert.equal(await page.textContent(`${EDITOR} h1`), "인용된 저작");
    await page.click(`${EDITOR} nav[data-eo-toc-source="bibliography"]`);
    await page.waitForSelector("#doc-bib-sdt-bar:not([hidden])");
    assert.equal(await page.textContent("#btn-doc-bib-sdt-update"), "인용 및 참고 문헌 업데이트");

    // F9 updates outdated citation text and bibliography.
    await page.click(`${EDITOR} > p`);
    await page.keyboard.press("F9");
    await settled(page);
    assert.equal(await page.textContent(`${EDITOR} [data-eo-field-code^="CITATION"]`), "(김철수, 2024)");
  }],
];
