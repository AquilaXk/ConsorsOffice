import assert from "node:assert/strict";

// Real WebKit + real Rust backend checks for Batch 3 (PD-489):
// 1. Real ZIP `.thmx` theme import via `convert_document_format` (`parse_thmx`) in Sheet/Slide/Doc with 1-step undo.
// 2. Sheet Error Check 3 non-error rules + options dialog + persisted `ignoredErrors`.
// 3. Sheet Formula Eval `<u>`/`<em>` tags + live Rust array summary `{1,2,3;4,5,6;7,8,…}`.
// 4. Watch Window right docking toggle, non-modal `Ctrl+Z` / `Escape` isolation.
// 5. Solver `진화` method & `차이값` (`dif`) relation.
// 6. Slide Compare object-level partial merge + 1-step undo.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const body = typeof data === "string" ? enc.encode(data) : data;
    const sum = crc32(body);
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    locals.push(lh, body);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centrals.push(ch);
    offset += lh.length + body.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return Array.from(out);
}

const THMX_COLORS = [
  "111827", "F9FAFB", "1F2937", "E5E7EB", "2563EB", "DC2626",
  "059669", "D97706", "7C3AED", "0D9488", "0284C7", "9333EA",
];
const THMX_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="실제테마"><a:themeElements><a:clrScheme name="C">${
  ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]
    .map((slot, i) => `<a:${slot}><a:srgbClr val="${THMX_COLORS[i]}"/></a:${slot}>`)
    .join("")
}</a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Arial"/><a:font script="Hang" typeface="나눔고딕"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="바탕"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
const REAL_THMX_BYTES = buildStoredZip([{ name: "theme/theme/theme1.xml", data: THMX_XML }]);

async function typeCell(page, ref, text) {
  await page.click(`#pane-sheet td[data-cell="${ref}"]`);
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

function trackPageErrors(page) {
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  return errs;
}

export const sheetPd489Steps = [
  ["PD-489 시트: 실제 .thmx ZIP 테마·오류 검사 비오류 3규칙·수식 계산 밑줄/기울임/배열·조사식 도킹·해 찾기 진화/차이값", async (page) => {
    const errs = trackPageErrors(page);

    // 1. Real ZIP .thmx import + swatch tiles + 1-step undo
    await page.evaluate(() => document.querySelector('[data-sheet-act="sheet-theme"]').click());
    await page.waitForSelector("#eo-theme-popup:not([hidden])");
    const tileCount = await page.locator("#eo-theme-popup .eo-theme-tile").count();
    assert.ok(tileCount >= 8, "swatch tiles rendered");
    await page.click("#eo-theme-popup .eo-theme-popup-options");
    await page.waitForSelector("#sheet-theme-dialog[open]");
    assert.ok(await page.locator("#btn-sheet-theme-browse").isVisible(), "browse button visible");
    await page.evaluate(async (arr) => {
      await window.__CONSORSOFFICE_SHEET_THEME__.importThmxBytes(new Uint8Array(arr));
    }, REAL_THMX_BYTES);
    await page.waitForFunction(() => !document.getElementById("sheet-theme-dialog").open && document.getElementById("eo-theme-popup").hidden);
    const themeCheck = await page.evaluate(() => ({
      theme: window.__CONSORSOFFICE_SHEET_TABLE_STYLE__.getTheme(),
      font: window.__CONSORSOFFICE_SHEET_DEFAULT_FONT__.get()?.name,
    }));
    assert.equal(themeCheck.theme[4], "2563eb");
    assert.equal(themeCheck.font, "바탕");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="studio-undo"]').click());
    await page.waitForFunction(() => window.__CONSORSOFFICE_SHEET_TABLE_STYLE__.getTheme() === null);

    // 2. Non-error rules + options dialog + ignoredErrors
    await typeCell(page, "A1", "10");
    await typeCell(page, "B1", "20");
    await typeCell(page, "C1", "=SUM(A1:B1)");
    await typeCell(page, "A2", "15");
    await typeCell(page, "B2", "25");
    await typeCell(page, "C2", "=A2*B2");
    await typeCell(page, "A3", "30");
    await typeCell(page, "B3", "40");
    await typeCell(page, "C3", "=SUM(A3:B3)");
    await typeCell(page, "D1", "'123");
    await typeCell(page, "E1", "5");
    await typeCell(page, "E2", "6");
    await typeCell(page, "E3", "7");
    await typeCell(page, "E4", "=SUM(E1:E2)");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="C3"]')?.textContent === "70");

    await page.click('#pane-sheet td[data-cell="A1"]');
    await page.evaluate(() => document.querySelector('[data-sheet-act="error-check"]').click());
    await page.waitForSelector("#sheet-errcheck-dialog[open]");
    const seen = [];
    for (let i = 0; i < 6; i += 1) {
      seen.push(await page.textContent("#sheet-errcheck-kind"));
      await page.click("#btn-sheet-errcheck-next");
    }
    assert.ok(seen.includes("일관성 없는 수식"), seen.join(","));
    assert.ok(seen.includes("텍스트로 저장된 숫자"), seen.join(","));
    assert.ok(seen.includes("인접 셀을 생략하는 수식"), seen.join(","));
    await page.click("#btn-sheet-errcheck-options");
    await page.waitForSelector("#sheet-errcheck-opts-dialog[open]");
    await page.click("#btn-sheet-errcheck-opts-ok");
    await page.waitForFunction(() => !document.getElementById("sheet-errcheck-opts-dialog").open);
    await page.click("#btn-sheet-errcheck-ignore");
    const ignoredCount = await page.evaluate(() => window.__CONSORSOFFICE_SHEET_LAYOUT__.getAll().Sheet1?.ignoredErrors?.length || 0);
    assert.ok(ignoredCount >= 1);
    await page.click("#sheet-errcheck-dialog [data-dialog-close]");
    await page.waitForFunction(() => !document.getElementById("sheet-errcheck-dialog").open);

    // 3. Formula Eval: <u>, <em>, and real Rust SEQUENCE(3,3) >8 array summary
    await typeCell(page, "G1", "2");
    await typeCell(page, "G2", "3");
    await typeCell(page, "H1", "=G1+G2");
    await typeCell(page, "I1", "=H1*4");
    await typeCell(page, "J1", "=SUM(SEQUENCE(3,3))");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="I1"]')?.textContent === "20");

    await page.click('#pane-sheet td[data-cell="I1"]');
    await page.evaluate(() => document.querySelector('[data-sheet-act="formula-eval"]').click());
    await page.waitForSelector("#sheet-evalformula-dialog[open]");
    assert.equal(await page.textContent("#sheet-evalformula-box u"), "H1");
    await page.click("#btn-sheet-evalformula-step");
    await page.waitForFunction(() => document.querySelector("#sheet-evalformula-box em")?.textContent === "5");
    assert.equal(await page.textContent("#sheet-evalformula-box u"), "5*4");
    await page.click("#sheet-evalformula-dialog [data-dialog-close]");
    await page.waitForFunction(() => !document.getElementById("sheet-evalformula-dialog").open);

    await page.click('#pane-sheet td[data-cell="J1"]');
    await page.evaluate(() => document.querySelector('[data-sheet-act="formula-eval"]').click());
    await page.waitForSelector("#sheet-evalformula-dialog[open]");
    await page.click("#btn-sheet-evalformula-step");
    await page.waitForFunction(() => document.querySelector("#sheet-evalformula-box em")?.textContent?.includes("…"));
    assert.equal(await page.textContent("#sheet-evalformula-box em"), "{1,2,3;4,5,6;7,8,…}");
    await page.click("#btn-sheet-evalformula-step");
    await page.waitForFunction(() => document.querySelector("#sheet-evalformula-box")?.textContent === "45");
    await page.click("#sheet-evalformula-dialog [data-dialog-close]");

    // 4. Watch Window right-docking toggle + Escape isolation (modal + cell edit) + module switch close
    await page.evaluate(() => document.querySelector('[data-sheet-act="watch-window"]').click());
    await page.waitForSelector("#sheet-watch-dialog[open]");
    await page.click("#btn-sheet-watch-dock");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-watch-dialog").classList.contains("sheet-watch-docked")), true);
    await page.click("#btn-sheet-watch-add");
    await page.waitForSelector("#sheet-watch-add-dialog[open]");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("sheet-watch-add-dialog").open);
    assert.equal(await page.evaluate(() => document.getElementById("sheet-watch-dialog").open), true);
    // Start inline cell edit, press Escape: cell edit cancels while docked Watch Window remains open.
    await page.click('#pane-sheet td[data-cell="G1"]');
    await page.keyboard.type("99");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="G1"]')?.textContent === "2");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-watch-dialog").open), true);
    // Switching away from SHEET closes docked Watch Window automatically.
    await page.evaluate(() => window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC"));
    await page.waitForFunction(() => !document.getElementById("sheet-watch-dialog").open);
    await page.evaluate(() => window.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET"));
    await page.evaluate(() => document.querySelector('[data-sheet-act="watch-window"]').click());
    await page.waitForSelector("#sheet-watch-dialog[open]");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("sheet-watch-dialog").open);

    // 5. Solver UI exposes Evolutionary & AllDifferent (`dif`)
    await page.evaluate(() => document.querySelector('[data-sheet-act="solver"]').click());
    await page.waitForSelector("#sheet-solver-dialog[open]");
    const opts = await page.evaluate(() => ({
      methods: [...document.querySelectorAll("#sheet-solver-method option")].map((o) => [o.value, o.textContent]),
      rels: [...document.querySelectorAll("#sheet-solver-c-rel option")].map((o) => [o.value, o.textContent]),
    }));
    assert.ok(opts.methods.some(([v, t]) => v === "evolutionary" && t.includes("진화")));
    assert.ok(opts.rels.some(([v, t]) => v === "dif" && t.includes("차이값")));
    await page.click("#sheet-solver-dialog [data-dialog-close]");
    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const slidePd489Steps = [
  ["PD-489 슬라이드: 실제 .thmx ZIP 테마 + 비교 개체 단위 부분 병합", async (page) => {
    const errs = trackPageErrors(page);
    const boxId = await page.evaluate(() => {
      const sc = window.__CONSORSOFFICE_SLIDE_CANVAS__;
      const box = sc.addElement({ id: "sh2", kind: "textbox", x: 40, y: 80, w: 180, h: 60, text: "이전", fill: "4F5BD5" });
      return box.id;
    });
    await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_RUN_ACT__("theme-gallery"));
    await page.waitForSelector("#eo-theme-popup:not([hidden])");
    assert.ok((await page.locator("#eo-theme-popup .eo-theme-tile").count()) >= 8);
    await page.evaluate(async (arr) => {
      await window.__CONSORSOFFICE_SLIDE_THEMES_UI__.importThmxBytes(new Uint8Array(arr));
    }, REAL_THMX_BYTES);
    await page.waitForFunction(() => document.getElementById("eo-theme-popup").hidden && !document.getElementById("slide-theme-dialog").open);
    const afterThmx = await page.evaluate((id) => {
      const s = window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide();
      return { name: s.colorScheme?.name, fill: s.elements.find((e) => e.id === id)?.fill };
    }, boxId);
    assert.equal(afterThmx.name, "실제테마");
    assert.equal(afterThmx.fill, "2563EB");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="studio-undo"]').click());
    await page.waitForFunction(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().colorScheme === undefined);

    // Object-level partial merge via real Rust PPTX encode+compareBytes
    const tgtPptx = await page.evaluate(async () => {
      const b64ToArr = window.__CONSORSOFFICE_SHEET_UTILS__.base64ToBytes;
      const res = await window.__CONSORSOFFICE_INVOKE_BACKEND__("convert_document_format", JSON.stringify({
        sourceFormat: "pptx",
        targetFormat: "pptx",
        slides: [{
          title: "1장",
          elements: [
            { id: "sh2", kind: "textbox", x: 40, y: 80, w: 180, h: 60, text: "새내용", fill: "4F5BD5" },
            { id: "sh3", kind: "shape", x: 260, y: 80, w: 100, h: 80, text: "추가개체", fill: "2E9E6B" },
          ],
        }],
      }));
      return Array.from(b64ToArr(res.convertedBase64));
    });
    await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-compare"));
    await page.waitForSelector("#slide-compare-dialog[open]");
    await page.evaluate(async (arr) => {
      await window.__CONSORSOFFICE_SLIDE_COMPARE__.compareBytes("target.pptx", new Uint8Array(arr));
    }, tgtPptx);
    await page.waitForSelector('#slide-compare-list input[data-slide-obj-key]');
    await page.evaluate(() => {
      // Uncheck slide checkbox first, then re-enable only "추가개체" (tests Set identity sync).
      const slideCb = document.querySelector('#slide-compare-list input[data-slide-merge-idx="0"]');
      if (!slideCb) throw new Error("missing slide checkbox");
      slideCb.checked = false;
      slideCb.dispatchEvent(new Event("change", { bubbles: true }));
      const cbs = [...document.querySelectorAll('#slide-compare-list input[data-slide-obj-key]')];
      const addCb = cbs.find((c) => c.parentElement.textContent.includes("추가개체"));
      if (!addCb) throw new Error("missing added object checkbox");
      addCb.checked = true;
      addCb.dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("btn-slide-compare-merge").click();
    });
    await page.waitForFunction(() => !document.getElementById("slide-compare-dialog").open);
    const mergedTexts = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().elements.map((e) => e.text));
    assert.ok(mergedTexts.includes("이전"), mergedTexts.join(","));
    assert.ok(mergedTexts.includes("추가개체"), mergedTexts.join(","));
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="studio-undo"]').click());
    await page.waitForFunction(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().elements.length === 1);
    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const docPd489Steps = [
  ["PD-489 문서: 실제 .thmx ZIP 테마 불러오기 + 스와치 타일 + 1단계 실행 취소", async (page) => {
    const errs = trackPageErrors(page);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="doc-design"]').click());
    await page.waitForSelector("#eo-theme-popup:not([hidden])");
    assert.ok((await page.locator("#eo-theme-popup .eo-theme-tile").count()) >= 8);
    await page.evaluate(async (arr) => {
      await window.__CONSORSOFFICE_DOC_DESIGN__.importThmxBytes(new Uint8Array(arr));
    }, REAL_THMX_BYTES);
    await page.waitForFunction(() => document.getElementById("eo-theme-popup").hidden && !document.getElementById("doc-design-dialog").open);
    const meta = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(document.getElementById("doc-editor").dataset.eoWordMeta));
    assert.equal(meta.docTheme?.name, "실제테마");
    assert.equal(meta.docTheme?.majorFont, "나눔고딕");
    assert.equal(meta.docTheme?.minorFont, "바탕");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="studio-undo"]').click());
    await page.waitForFunction(() => {
      const m = window.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(document.getElementById("doc-editor").dataset.eoWordMeta);
      return m.docTheme === undefined;
    });
    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];
