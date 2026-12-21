import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO, sleep } from "./support.mjs";

// Table pagination in the real page layout: rows split at page boundaries with spacer rows, title rows repeat
// on later pages, and the save payload / structure grid / snapshots see only the real rows.

const openCorpus = async (page, rel) => {
  const b64 = fs.readFileSync(path.join(REPO, "fixtures/real-corpus", rel)).toString("base64");
  const name = path.basename(rel);
  return page.evaluate(async ([fileName, base64]) => {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const previous = window.confirm;
    window.confirm = () => true;
    try {
      return await window.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
    } finally {
      window.confirm = previous;
    }
  }, [name, b64]);
};

const inspectTableStep = async (page) => {
  const result = await page.evaluate(() => {
    const editor = document.getElementById("doc-editor");
    editor.replaceChildren();
    const before = document.createElement("p");
    before.textContent = "표 앞 문단";
    editor.appendChild(before);
    const table = document.createElement("table");
    table.className = "doc-inline-table";
    table.dataset.eoHeaderRows = "1";
    table.style.width = "620px";
    const body = document.createElement("tbody");
    for (let r = 0; r < 100; r += 1) {
      const tr = document.createElement("tr");
      for (let c = 0; c < 3; c += 1) {
        const td = document.createElement("td");
        td.textContent = r === 0 ? `머리글 ${c}` : `행 ${r} 값 ${c}`;
        if (r === 0) td.style.fontWeight = "700";
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    editor.appendChild(table);
    const after = document.createElement("p");
    after.textContent = "표 뒤 문단";
    editor.appendChild(after);
    const api = window.__CONSORSOFFICE_DOC_PAGES__;
    api.layoutNow();
    const geo = api.geometry();
    const plan = api.printPlan();
    const unit = plan.units.find((u) => u.el === table);
    const ed = editor.getBoundingClientRect();
    const rows = Array.from(table.querySelectorAll("tr"));
    const realRows = rows.filter((tr) => tr.dataset.eoPgArtifact === undefined);
    const repeatRows = rows.filter((tr) => tr.dataset.eoPgArtifact === "repeat");
    const spacerRows = rows.filter((tr) => tr.dataset.eoPgArtifact === "spacer");
    const contentBounds = rows
      .filter((tr) => tr.dataset.eoPgArtifact !== "spacer")
      .map((tr) => {
        const rect = tr.getBoundingClientRect();
        const top = rect.top - ed.top;
        const page = Math.floor((top + 0.01) / geo.pitch);
        return {
          tag: tr.dataset.eoPgArtifact || "row",
          text: tr.textContent.slice(0, 10),
          page,
          offset: top - page * geo.pitch,
          bottomOffset: top - page * geo.pitch + rect.height,
        };
      });
    const saveBlock = window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor).find((b) => b.type === "table");
    const grid = window.__CONSORSOFFICE_DOC_TABLE_GRID__;
    const snapshot = window.__CONSORSOFFICE_SHEET_UTILS__.serializeDomChildren(editor);
    const countRows = (nodes) => nodes.reduce((sum, node) => sum + (node.tag === "tr" ? 1 : 0) + countRows(node.children || []), 0);
    const beforeOff = {
      pageCount: api.pageCount(),
      breaks: unit?.table?.breaks || [],
      fragments: unit?.table?.fragments || [],
      repeatCount: repeatRows.length,
      spacerCount: spacerRows.length,
      realRows: realRows.length,
      repeatText: repeatRows[0]?.textContent || "",
      contentBounds,
      tableBottom: table.getBoundingClientRect().bottom - ed.top,
      afterTop: after.getBoundingClientRect().top - ed.top,
      afterPage: api.pageOf(after),
      planHeight: unit?.height,
      tableHeight: table.getBoundingClientRect().height,
      saveRows: saveBlock?.rows?.length,
      saveHeaderRows: saveBlock?.headerRows,
      saveFirst: saveBlock?.rows?.[0]?.[0]?.text,
      saveLast: saveBlock?.rows?.at(-1)?.[0]?.text,
      gridRows: grid.layoutOf(table).trs.length,
      snapshotRows: countRows(snapshot),
    };
    table.removeAttribute("data-eo-header-rows");
    api.layoutNow();
    const offRepeats = table.querySelectorAll('tr[data-eo-pg-artifact="repeat"]').length;
    const offSpacers = table.querySelectorAll('tr[data-eo-pg-artifact="spacer"]').length;
    table.dataset.eoHeaderRows = "1";
    api.layoutNow();
    const onRepeats = table.querySelectorAll('tr[data-eo-pg-artifact="repeat"]').length;
    return { beforeOff, offRepeats, offSpacers, onRepeats, geo };
  });
  const { beforeOff, geo } = result;
  assert.ok(beforeOff.pageCount >= 3, `100-row table spans at least three pages, got ${beforeOff.pageCount}`);
  assert.equal(beforeOff.realRows, 100);
  assert.ok(beforeOff.breaks.length >= 2, "the table breaks on each page boundary");
  assert.ok(beforeOff.repeatCount >= 2, "each later page repeats the title row");
  assert.equal(beforeOff.repeatText, "머리글 0머리글 1머리글 2");
  assert.equal(beforeOff.spacerCount, beforeOff.breaks.length);
  for (const row of beforeOff.contentBounds) {
    assert.ok(row.offset >= geo.contentTop - 0.5, `${row.tag} ${row.text} starts inside the content top (offset ${row.offset})`);
    assert.ok(row.bottomOffset <= geo.contentBottom + 0.5, `${row.tag} ${row.text} ends inside the content bottom (bottom ${row.bottomOffset})`);
  }
  assert.ok(Math.abs(beforeOff.planHeight - beforeOff.tableHeight) < 0.6, "planned table height matches the measured DOM height");
  assert.ok(beforeOff.afterTop >= beforeOff.tableBottom - 0.6, "the following paragraph stays below the table");
  const afterPage = Math.floor((beforeOff.afterTop + 0.01) / geo.pitch);
  const afterOffset = beforeOff.afterTop - afterPage * geo.pitch;
  assert.ok(afterOffset >= geo.contentTop - 0.5 && afterOffset < geo.contentBottom, "the following paragraph sits in a page content area");
  assert.equal(beforeOff.afterPage, afterPage + 1);
  assert.equal(beforeOff.saveRows, 100, "the save payload keeps only the real rows");
  assert.equal(beforeOff.saveHeaderRows, 1);
  assert.equal(beforeOff.saveFirst, "머리글 0");
  assert.equal(beforeOff.saveLast, "행 99 값 0");
  assert.equal(beforeOff.gridRows, 100, "table structure edits do not see the page layout rows");
  assert.equal(beforeOff.snapshotRows, 100, "editor snapshots do not keep the page layout rows");
  assert.equal(result.offRepeats, 0, "turning off title repeat removes the repeated rows");
  assert.equal(result.offSpacers, beforeOff.breaks.length, "the row breaks stay after title repeat is turned off");
  assert.equal(result.onRepeats, beforeOff.repeatCount, "turning title repeat back on restores them");
};

export const docTablePageSteps = [
  ["DOC: a long table splits across pages with repeated header rows, and save, grid and snapshots see only the real rows", inspectTableStep],
  ["DOC: real corpus table documents open intact and a long table built from the corpus splits with a repeated header", async (page) => {
    await page.waitForSelector("#doc-editor");
    await sleep(250);
    const opened = await openCorpus(page, "docx/docx-033.docx");
    assert.equal(opened?.ok, true, "the real corpus docx opens: " + JSON.stringify(opened));
    await sleep(200);
    const corpus = await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      const tables = Array.from(editor.querySelectorAll("table.doc-inline-table"));
      const rowsOf = (table) => Array.from(table.querySelectorAll("tr")).filter((tr) => tr.dataset.eoPgArtifact === undefined);
      const largest = tables.slice().sort((a, b) => rowsOf(b).length - rowsOf(a).length)[0];
      if (!largest) return { tables: tables.length, error: "no corpus table" };
      const body = largest.querySelector("tbody") || largest;
      const seed = rowsOf(largest);
      const originalCount = seed.length;
      const firstText = seed[0]?.textContent || "";
      const clones = seed.slice(1).map((tr) => tr.cloneNode(true));
      let index = 0;
      while (rowsOf(largest).length < 90) {
        const source = clones.length > 0 ? clones[index % clones.length] : seed[0].cloneNode(true);
        body.appendChild(source.cloneNode(true));
        index += 1;
      }
      largest.dataset.eoHeaderRows = "1";
      window.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
      const rows = rowsOf(largest);
      const repeats = Array.from(largest.querySelectorAll('tr[data-eo-pg-artifact="repeat"]'));
      const spacers = Array.from(largest.querySelectorAll('tr[data-eo-pg-artifact="spacer"]'));
      const saveBlock = window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor).find((b) => b.type === "table");
      const grid = window.__CONSORSOFFICE_DOC_TABLE_GRID__;
      return {
        tables: tables.length,
        originalCount,
        firstText,
        rowCount: rows.length,
        pageCount: window.__CONSORSOFFICE_DOC_PAGES__.pageCount(),
        repeatCount: repeats.length,
        repeatText: repeats[0]?.textContent || "",
        spacerCount: spacers.length,
        saveRows: saveBlock?.rows?.length,
        saveHeaderRows: saveBlock?.headerRows,
        gridRows: grid.layoutOf(largest).trs.length,
      };
    });
    assert.ok(corpus.tables >= 1, "the corpus document opens with its tables");
    assert.ok(corpus.originalCount >= 1);
    assert.ok(corpus.pageCount >= 2, "the long corpus table spans pages");
    assert.ok(corpus.spacerCount >= 1, "the table breaks between rows");
    assert.ok(corpus.repeatCount >= 1, "the title row repeats on a later page");
    assert.equal(corpus.repeatText, corpus.firstText);
    assert.equal(corpus.saveRows, corpus.rowCount);
    assert.equal(corpus.saveHeaderRows, 1);
    assert.equal(corpus.gridRows, corpus.rowCount);

    const opened2 = await openCorpus(page, "docx/docx-036.docx");
    assert.equal(opened2?.ok, true, "a second real corpus docx opens: " + JSON.stringify(opened2));
    await sleep(200);
    const second = await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      const tables = Array.from(editor.querySelectorAll("table.doc-inline-table"));
      window.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
      const rowsOf = (table) => Array.from(table.querySelectorAll("tr")).filter((tr) => tr.dataset.eoPgArtifact === undefined).length;
      return {
        tables: tables.length,
        rowCounts: tables.map(rowsOf),
        saveTables: window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor).filter((b) => b.type === "table").map((b) => b.rows.length),
      };
    });
    assert.ok(second.tables >= 1, "the second corpus document keeps its tables");
    assert.deepEqual(second.saveTables, second.rowCounts, "the short corpus tables save every real row");
  }],
];
