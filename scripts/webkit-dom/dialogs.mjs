import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { analyzeDialog, analyzeFooterOrder, collectDialog, CONTROL_SELECTOR, measureDialog, NON_BOX_TAGS, ROW_SELECTOR } from "./dialog-layout.mjs";
import { REPO, paste } from "./support.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./dialog-known.mjs";

// The dialog layout steps of the WebKit suite (docs/design-system.md, "대화상자 부품 키트"): each step opens one dialog (or one
// tab of it) through the menu command a user would use, measures it (dialog-layout.mjs) and fails with the dialog, the
// element and the measured values. What a dialog already breaks is listed per step in dialog-known.mjs; that list only shrinks.
//
// A dialog that needs a selection or an object gets it in its opening steps (a pasted table, a pasted picture, a made table).
// The slide, PDF, base and board windows have their own lists, covering every `<dialog>` element in index.html.

const click = (selector) => (page) => page.evaluate((target) => document.querySelector(target).click(), selector);
/**
 * Clicks a tab only after its dialog is open and hydrated, then wait for `aria-selected="true"`.
 * A click sent before the opener finishes (or before lazy hydration) silently leaves the default tab
 * showing, which used to let the hidden-tab layout steps measure the wrong pane and pass.
 */
const tab = (dialogId, selector) => async (page) => {
  await page.waitForSelector(`#${dialogId}[open]`);
  await page.evaluate((target) => document.querySelector(target).click(), selector);
  await page.waitForFunction(([id, target]) => {
    const el = document.querySelector(target);
    return Boolean(el && el.closest(`#${id}`) && el.getAttribute("aria-selected") === "true");
  }, [dialogId, selector]);
};
const paletteCommand = (query, title) => async (page) => {
  await page.click("#btn-command-palette");
  await page.fill("#cmd-search-input", query);
  await page.evaluate((label) => {
    const item = [...document.querySelectorAll("#cmd-palette-list .cp-item")].find((li) => li.querySelector(".cp-item-label")?.textContent === label);
    if (!item) throw new Error(`missing palette command: ${label}`);
    item.click();
  }, title);
};
const choose = (selector, value) => (page) => page.evaluate(([target, picked]) => {
  const select = document.querySelector(target);
  select.value = picked;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}, [selector, value]);
/**
 * State guard for conditional dialogs: the element a step turns on must sit inside the open dialog,
 * be outside any hidden ancestor, and have a real box before the step measures the dialog. A step
 * that looks for a hidden remove button or conditional row fails here instead of silently measuring
 * the default state and passing.
 */
const shown = (dialogId, selector) => async (page) => {
  await page.waitForSelector(`#${dialogId}[open]`);
  await page.waitForFunction(([id, target]) => {
    const el = document.querySelector(target);
    if (!el || !el.closest(`#${id}`) || el.hidden || el.closest("[hidden]")) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
  }, [dialogId, selector]);
};
/** Waits until a conditional element a state switch turns off is hidden (no box or hidden ancestor). */
const hidden = (dialogId, selector) => async (page) => {
  await page.waitForSelector(`#${dialogId}[open]`);
  await page.waitForFunction(([id, target]) => {
    const el = document.querySelector(target);
    if (!el || !el.closest(`#${id}`)) return false;
    if (el.hidden || el.closest("[hidden]")) return true;
    const rect = el.getBoundingClientRect();
    return rect.width === 0 || rect.height === 0 || getComputedStyle(el).visibility === "hidden";
  }, [dialogId, selector]);
};
/** Same guard for the aria-selected tab or option a state switch set. */
const selected = (dialogId, selector) => async (page) => {
  await page.waitForFunction(([id, target]) => {
    const el = document.querySelector(target);
    return Boolean(el && el.closest(`#${id}`) && el.getAttribute("aria-selected") === "true");
  }, [dialogId, selector]);
};
/** Picks a select value and waits until the conditional element the value reveals is shown. */
const chooseShown = (dialogId, selector, value, revealed) => async (page) => {
  await page.evaluate(([target, picked]) => {
    const select = document.querySelector(target);
    select.value = picked;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, [selector, value]);
  if (revealed) await shown(dialogId, revealed)(page);
};
/** Waits until the dialog holds `count` visible boxes matching `selector` (dynamic rows a choice rebuilds). */
const shownCount = (dialogId, selector, count) => async (page) => {
  await page.waitForSelector(`#${dialogId}[open]`);
  await page.waitForFunction(([id, target, expected]) => {
    const root = document.getElementById(id);
    if (!root) return false;
    const visible = [...root.querySelectorAll(target)].filter((el) => {
      if (el.hidden || el.closest("[hidden]")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
    });
    return visible.length === expected;
  }, [dialogId, selector, count]);
};
/** Waits until a state attribute inside the open dialog has the switched value. */
const attr = (dialogId, selector, name, value) => async (page) => {
  await page.waitForFunction(([id, target, attrName, expected]) => {
    const el = document.querySelector(target);
    return Boolean(el && el.closest(`#${id}`) && !el.closest("[hidden]") && el.getAttribute(attrName) === expected);
  }, [dialogId, selector, name, value]);
};
/**
 * Installs the desktop shell mock the page expects for settings that come from the shell: the enterprise
 * policy snapshot (`enterprise`), the local user template list (`template`), and the external MCP
 * tools (`mcp`). It answers only the shell commands the dialog reads and lets the rest answer an empty ok.
 */
const shellMock = (kind) => (page) => page.evaluate((mockKind) => {
  window.__CONSORSOFFICE_SHELL_TOKEN__ = "dialog-layout";
  const enterpriseState = {
    activeProvider: "openai",
    activeModel: "corp-model",
    reasoningEffort: "medium",
    urlsByProvider: { openai: "https://gateway.corp.example/v1" },
    modelsByProvider: { openai: "corp-model" },
    fastModelsByProvider: {},
    keysByProvider: {},
    keyUrlsByProvider: {},
    discoveredByProvider: {},
    allowLanLocal: false,
    useSystemProxy: true,
    systemProxyDetected: false,
    version: 1,
    enterprise: {
      managed: true,
      provider: "openai",
      baseUrl: "https://gateway.corp.example/v1",
      model: "corp-model",
      lockProvider: true,
      proxyConfigured: true,
      caBundleConfigured: true,
      source: "file",
    },
  };
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      if (cmd === "get_copilot_shared_state" || cmd === "set_copilot_shared_state") return JSON.parse(JSON.stringify(enterpriseState));
      if (cmd === "list_user_templates") return [{ id: "0123456789abcdef", name: "내 업무 양식", format: "docx", created_at: 1 }];
      if (cmd === "delete_user_template") return { ok: true };
      if (cmd === "get_mcp_registration_status") return { targets: [{ id: "user_mcp_config", label: "사용자 표준 MCP 설정", registered: false, exists: false }] };
      if (cmd === "get_mcp_client_status") return { status: "ok", tools: [] };
      if (cmd === "ipc_dispatch") {
        let payload = {};
        try { payload = JSON.parse(args?.payload || "{}"); } catch { payload = {}; }
        if (payload.action === "copilot_mcp_info") {
          return { status: "ok", serverName: "consorsoffice", protocolVersion: "2025-03-26", command: "consorsoffice-app", args: ["--mcp"], toolCount: 1, tools: [{ name: "inspect_document" }] };
        }
        if (payload.action === "copilot_mcp_list_tools") {
          return { status: "ok", tools: [{ name: "mcp__0123456789ab__lookup", serverId: "0123456789ab", toolName: "lookup", inputSchema: { type: "object" } }] };
        }
        return { status: "ok" };
      }
      return mockKind === "mcp" ? { status: "ok" } : null;
    },
  };
}, kind);

/** Three numbers in A1:A3, so the sort dialog has rows to sort. */
async function typeColumn(page) {
  await page.click('#pane-sheet td[data-cell="A1"]');
  for (const value of ["3", "1", "2"]) {
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
  }
  await page.click('#pane-sheet td[data-cell="A1"]');
}

/** A formula in B1 over A1, selected, and the same with A1 at 0 so the formula is an error. */
const typeFormulaCell = (first) => async (page) => {
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.keyboard.type(first);
  await page.keyboard.press("Tab");
  await page.keyboard.type("=1/A1");
  await page.keyboard.press("Enter");
  await page.waitForFunction((text) => document.querySelector('#pane-sheet td[data-cell="B1"]').textContent === text, first === "0" ? "#DIV/0!" : "0.5");
  await page.click(first === "0" ? '#pane-sheet td[data-cell="A1"]' : '#pane-sheet td[data-cell="B1"]');
};

const wait = (selector, options) => (page) => page.waitForSelector(selector, options);
/** A line sparkline in F1 over A1:A3, selected, so the 스파크라인 bar and its 표식 색 dialog exist. */
async function makeSparkline(page) {
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="spark-line"]').click();
    document.getElementById("sheet-spark-data").value = "A1:A3";
    document.getElementById("sheet-spark-place").value = "F1";
    document.getElementById("btn-sheet-spark-ok").click();
  });
  await page.waitForSelector('#pane-sheet td[data-cell="F1"][data-spark]');
  await page.click('#pane-sheet td[data-cell="F1"]');
  await page.waitForSelector("#sheet-spark-bar:not([hidden])");
}
/** A real pointer click, for the buttons that a script `click()` does not reach (the table tab's). */
const press = (selector) => (page) => page.click(selector);
/** The filter panel of A1 (a column with a header), then its "조건 필터…" row. */
const CUSTOM_FILTER = [typeColumn, click('[data-sheet-act="filter-toggle"]'), (page) => page.keyboard.press("Alt+ArrowDown"), wait("[data-filter-act=custom]"), click("[data-filter-act=custom]")];
/** A table over A1:A3 (the create dialog confirmed), so the table tab and its slicer and style dialogs exist. */
const MAKE_TABLE = [typeColumn, click('[data-studio-menu-cmd="insert-table"]'), wait("#sheet-table-dialog[open]"), click("#btn-sheet-table-ok")];
/** A 1x1 picture in the sheet, opened for its size and alternative text. */
async function openPicture(page) {
  await page.evaluate(async () => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const media = window.__CONSORSOFFICE_SHEET_MEDIA__;
    const res = await media.insertPictureFromBytes(png, "image/png");
    media.openImageDialog(res.id ?? res.image?.id ?? media.getSelectedImageId());
  });
}

/** Opens 시나리오 관리자 ▸ 추가 and fills the name and the changing cell, so the next buttons reach the values and summary dialogs. */
async function scenarioEditFilled(page) {
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="scenario-manager"]').click();
    document.getElementById("btn-sheet-scenario-add").click();
    document.getElementById("sheet-scenario-name").value = "높음";
    document.getElementById("sheet-scenario-changing").value = "A1";
  });
}

/** Shows the 해 찾기 결과 dialog as it is when a solution is found. */
async function openSolverResult(page) {
  await page.evaluate(() => {
    document.getElementById("sheet-solver-result-text").textContent = "해 찾기에서 해를 찾았습니다. 모든 제한 조건과 최적 상태가 만족되었습니다.";
    document.getElementById("sheet-solver-result-dialog").showModal();
  });
}

/** Seeds a sample pivot entry on Sheet1 and opens the 피벗 차트 dialog. */
async function openPivotChart(page) {
  await page.evaluate(() => {
    window.__CONSORSOFFICE_SHEET_LAYOUT__?.setPivots?.("Sheet1", [
      {
        name: "PivotTable1",
        cacheId: 1,
        sourceSheet: "Sheet1",
        sourceRange: "A1:B3",
        hasHeader: true,
        location: "D1:E3",
        fieldNames: ["항목", "매출"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", label: "합계: 매출" }],
        filters: [],
        slicers: [],
      },
    ]);
    document.querySelector('[data-sheet-act="insert-pivot-chart"]').click();
  });
}

async function openPivotChartFilter(page) {
  await page.evaluate(() => {
    window.__CONSORSOFFICE_SHEET_LAYOUT__?.setPivots?.("Sheet1", [
      {
        name: "PivotTable1",
        cacheId: 1,
        sourceSheet: "Sheet1",
        sourceRange: "A1:B3",
        hasHeader: true,
        location: "D1:E3",
        fieldNames: ["항목", "매출"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", label: "합계: 매출" }],
        filters: [],
        slicers: [],
      },
    ]);
    window.__CONSORSOFFICE_SHEET_PIVOT_CHART__?.openFieldFilterDialog?.("Sheet1", "PivotTable1", 0);
  });
}

/** Seeds a sample pivot on Sheet1, selects a cell inside it and opens the 피벗 테이블 옵션 dialog from the pivot toolbar. */
async function openPivotOptions(page) {
  await page.evaluate(() => {
    window.__CONSORSOFFICE_SHEET_LAYOUT__?.setPivots?.("Sheet1", [
      {
        name: "PivotTable1",
        cacheId: 1,
        sourceSheet: "Sheet1",
        sourceRange: "A1:B3",
        hasHeader: true,
        location: "D1:E3",
        fieldNames: ["항목", "매출"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", name: "합계: 매출" }],
        filters: [],
        slicers: [],
      },
    ]);
  });
  await page.click('#pane-sheet td[data-cell="D1"]');
  await page.waitForSelector("#sheet-pivot-bar:not([hidden])");
  await page.click('#sheet-pivot-bar [data-pivot-act="options"]');
}

/** Opens 피벗 테이블 옵션 ▸ 요약 및 필터 and its 사용자 지정 목록 subdialog. */
async function openCustomLists(page) {
  await openPivotOptions(page);
  await page.waitForSelector("#sheet-pivot-options-dialog[open]");
  await page.click('[data-pivot-opt-tab="totals"]');
  await page.click("#btn-sheet-pivot-opt-custom-lists");
  await page.waitForSelector("#sheet-custom-lists-dialog[open]");
}

/** Opens SHEET 옵션 ▸ 고급 ▸ 일반 and its 사용자 지정 목록 편집 global subdialog (PD-1182). */
async function openGlobalCustomLists(page) {
  await page.evaluate(() => {
    document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]')?.click();
  });
  await page.waitForSelector("#sheet-options-dialog[open]");
  await page.click('[data-sheet-opt-tab="advanced"]');
  await page.click("#btn-sheet-opt-edit-custom-lists");
  await page.waitForSelector("#sheet-custom-lists-dialog[open]");
}

/** Opens SHEET 옵션 ▸ 데이터 and its 기본 레이아웃 편집 subdialog. */
async function openDefaultLayout(page) {
  await page.evaluate(() => {
    document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]')?.click();
  });
  await page.waitForSelector("#sheet-options-dialog[open]");
  await page.click('[data-sheet-opt-tab="data"]');
  await page.click("#btn-sheet-opt-data-edit-layout");
}

/** Sets up A1=10, B1==A1*2 and solves Goal Seek (B1 -> 20 by changing A1) to open the result dialog. */
async function openGoalSeekResult(page) {
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.keyboard.type("10");
  await page.keyboard.press("Tab");
  await page.keyboard.type("=A1*2");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B1"]')?.textContent === "20");
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="goal-seek"]').click();
  });
  await page.waitForSelector("#sheet-goalseek-dialog[open]");
  await page.evaluate(() => {
    document.getElementById("sheet-goalseek-formula").value = "B1";
    document.getElementById("sheet-goalseek-goal").value = "20";
    document.getElementById("sheet-goalseek-changing").value = "A1";
    document.getElementById("btn-sheet-goalseek-ok").click();
  });
}

/** Defines a named range then opens the 이름 붙여넣기 dialog. */
async function defineAndPasteName(page) {
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="name-define"]').click();
    document.getElementById("sheet-name-edit-name").value = "매출";
    document.getElementById("sheet-name-edit-refers").value = "=Sheet1!$A$1";
    document.getElementById("btn-sheet-name-edit-apply").click();
    document.querySelector('[data-sheet-act="name-paste"]').click();
  });
}

/** Defines a named range, opens 이름 관리자, selects it and opens the 삭제 확인 alert dialog. */
async function openNameDelete(page) {
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="name-define"]').click();
    document.getElementById("sheet-name-edit-name").value = "매출";
    document.getElementById("sheet-name-edit-refers").value = "=Sheet1!$A$1";
    document.getElementById("btn-sheet-name-edit-apply").click();
    document.querySelector('[data-sheet-act="name-manage"]').click();
  });
  await page.waitForSelector("#sheet-names-list li");
  await page.click("#sheet-names-list li");
  await page.click("#btn-sheet-names-delete");
}

/** Adds a whole-number validation rule on A1 and enters an invalid value to open the alert dialog. */
async function openDvAlert(page) {
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="data-validation"]').click());
  await page.waitForSelector("#sheet-dv-dialog[open]");
  await page.evaluate(() => {
    document.getElementById("sheet-dv-range").value = "A1";
    document.getElementById("sheet-dv-a").value = "10";
    document.getElementById("sheet-dv-b").value = "20";
    document.getElementById("btn-sheet-dv-apply").click();
  });
  await page.waitForSelector("#sheet-dv-dialog[open]", { state: "hidden" });
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.keyboard.type("1");
  await page.keyboard.press("Enter");
}

/** Protects the sheet without a password and attempts a locked-cell edit to open the alert dialog. */
async function openProtectAlert(page) {
  await page.evaluate(() => {
    document.querySelector('[data-sheet-act="sheet-protect"]').click();
    document.getElementById("btn-sheet-protect-apply").click();
  });
  await page.waitForSelector("#sheet-protect-dialog[open]", { state: "hidden" });
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.keyboard.type("x");
}

/** Protects the sheet with a password and triggers unprotect to open the password prompt dialog. */
async function openProtectPassword(page) {
  await page.evaluate(() => document.querySelector('[data-sheet-act="sheet-protect"]').click());
  await page.waitForSelector("#sheet-protect-dialog[open]");
  await page.evaluate(() => {
    const usePw = document.getElementById("sheet-protect-use-password");
    usePw.checked = true;
    usePw.dispatchEvent(new Event("change", { bubbles: true }));
    document.getElementById("sheet-protect-password").value = "1234";
    document.getElementById("sheet-protect-confirm").value = "1234";
    document.getElementById("btn-sheet-protect-apply").click();
  });
  await page.waitForSelector("#sheet-protect-dialog[open]", { state: "hidden" });
  await page.evaluate(() => document.querySelector('[data-sheet-act="sheet-protect"]').click());
}

const CELL_FORMAT = click('[data-sheet-numfmt="dialog"]');
const PAGE_SETUP = click('[data-sheet-act="page-setup"]');
/** A header picture inserted into the header/footer edit modal, then its format dialog opened. */
const HF_PICTURE_FORMAT = async (page) => {
  await PAGE_SETUP(page);
  await click('[data-sp-tab="headerfooter"]')(page);
  await click("#sp-header-edit-btn")(page);
  await page.waitForSelector("#sheet-hf-edit-dialog[open]");
  await page.setInputFiles("#sp-hf-picture-file", {
    name: "hf.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
  });
  await page.waitForFunction(() => !document.getElementById("sp-hf-picture-format").disabled);
  await click("#sp-hf-picture-format")(page);
};

/** Opens the header/footer text format dialog with a selected run. */
const HF_TEXT_FORMAT = async (page) => {
  await PAGE_SETUP(page);
  await click('[data-sp-tab="headerfooter"]')(page);
  await click("#sp-header-edit-btn")(page);
  await page.waitForSelector("#sheet-hf-edit-dialog[open]");
  await page.evaluate(() => {
    const area = document.getElementById("sp-hf-edit-left");
    area.value = "가나다";
    area.focus();
    area.setSelectionRange(0, 2);
  });
  await click("#sp-hf-text-format")(page);
};

/** A1 holds a hyperlink, so the hyperlink dialog opens in its edit state with the remove button. */
async function openSheetLinkEdit(page) {
  await page.click('#pane-sheet td[data-cell="A1"]');
  await page.keyboard.type("안내");
  await page.keyboard.press("Enter");
  await page.click('#pane-sheet td[data-cell="A1"]');
  await click('[data-studio-menu-cmd="insert-link"]')(page);
  await page.waitForSelector("#sheet-link-dialog[open]");
  await page.evaluate(() => {
    const input = document.getElementById("sheet-link-address");
    input.value = "https://example.com/guide";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("#btn-sheet-link-apply")(page);
  await page.waitForSelector("#sheet-link-dialog[open]", { state: "hidden" });
  await page.waitForFunction(() => Boolean(document.querySelector('#pane-sheet td[data-cell="A1"]')?.dataset?.link));
  await click('[data-studio-menu-cmd="insert-link"]')(page);
}

/** `[step name, dialog id, ways to open it]`. */
const DATA_VALIDATION = async (page) => {
  await click('[data-studio-menu-cmd="data-validation"]')(page);
  await page.waitForSelector("#sheet-dv-dialog[open]");
};
/** Every remaining 데이터 분석 tool and the row whose visibility proves the tool state is on. */
const ANALYSIS_TOOL_STEPS = [
  ["데이터 분석 기술 통계법", "descriptive", "#sheet-analysis-row-conf"],
  ["데이터 분석 일원 배치법", "anovaSingle", "#sheet-analysis-row-group"],
  ["데이터 분석 반복 있는 이원 배치법", "anovaTwoReplication", "#sheet-analysis-row-rps"],
  ["데이터 분석 반복 없는 이원 배치법", "anovaTwoWithoutReplication", "#sheet-analysis-row-alpha"],
  ["데이터 분석 상관 분석", "correlation", "#sheet-analysis-row-group"],
  ["데이터 분석 공분산", "covariance", "#sheet-analysis-row-group"],
  ["데이터 분석 지수 평활법", "exponentialSmoothing", "#sheet-analysis-row-damping"],
  ["데이터 분석 F-검정", "fTest", "#sheet-analysis-row-input2"],
  ["데이터 분석 푸리에", "fourier", "#sheet-analysis-row-inverse"],
  ["데이터 분석 히스토그램", "histogram", "#sheet-analysis-row-input2"],
  ["데이터 분석 이동 평균", "movingAverage", "#sheet-analysis-row-interval"],
  ["데이터 분석 순위 및 백분율", "rankPercentile", "#sheet-analysis-row-group"],
  ["데이터 분석 t-검정 쌍체 비교", "tTestPaired", "#sheet-analysis-row-meandiff"],
  ["데이터 분석 t-검정 등분산 가정", "tTestEqual", "#sheet-analysis-row-meandiff"],
  ["데이터 분석 t-검정 이분산 가정", "tTestUnequal", "#sheet-analysis-row-meandiff"],
  ["데이터 분석 z-검정", "zTest", "#sheet-analysis-row-zvar1"],
];
/** A real two-sheet workbook fixture for the data import and mail-merge sheet chooser. */
const MULTI_SHEET_XLSX = () => fs.readFileSync(path.join(REPO, "fixtures/real-corpus/xlsx/xlsx-037.xlsx"));
export const SHEET_DIALOGS = [
  ["셀 서식 표시 형식", "sheet-numfmt-dialog", [CELL_FORMAT]],
  ["셀 서식 맞춤", "sheet-numfmt-dialog", [CELL_FORMAT, click('[data-fmt-tab="align"]')]],
  ["셀 서식 글꼴", "sheet-numfmt-dialog", [CELL_FORMAT, click('[data-fmt-tab="font"]')]],
  ["셀 서식 테두리 및 채우기", "sheet-numfmt-dialog", [CELL_FORMAT, click('[data-fmt-tab="border"]')]],
  ["셀 서식 보호", "sheet-numfmt-dialog", [CELL_FORMAT, click('[data-fmt-tab="protect"]')]],
  ["셀 서식 통화", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="currency"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="symbol"]')]],
  ["셀 서식 날짜", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="date"]'), shown("sheet-numfmt-dialog", "#sheet-numfmt-list-select")]],
  ["셀 서식 사용자 지정", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="custom"]'), shown("sheet-numfmt-dialog", "#sheet-numfmt-code")]],
  ["셀 서식 일반", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="general"]'), selected("sheet-numfmt-dialog", '#sheet-numfmt-kind-list [data-kind="general"]')]],
  ["셀 서식 숫자", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="number"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="thousands"]')]],
  ["셀 서식 회계", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="accounting"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="symbol"]')]],
  ["셀 서식 시간", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="time"]'), shown("sheet-numfmt-dialog", "#sheet-numfmt-list-select")]],
  ["셀 서식 백분율", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="percent"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="decimals"]')]],
  ["셀 서식 분수", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="fraction"]'), shown("sheet-numfmt-dialog", "#sheet-numfmt-list-select")]],
  ["셀 서식 지수", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="scientific"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="decimals"]')]],
  ["셀 서식 텍스트", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="text"]'), shown("sheet-numfmt-dialog", '[data-numfmt-field="code"]')]],
  ["셀 서식 기타", "sheet-numfmt-dialog", [CELL_FORMAT, wait("#sheet-numfmt-dialog[open]"), click('#sheet-numfmt-kind-list [data-kind="special"]'), shown("sheet-numfmt-dialog", "#sheet-numfmt-list-select")]],
  ["데이터 유효성 검사 설정", "sheet-dv-dialog", [DATA_VALIDATION]],
  ["데이터 유효성 검사 설명 메시지", "sheet-dv-dialog", [DATA_VALIDATION, click('[data-dv-tab="prompt"]')]],
  ["데이터 유효성 검사 오류 메시지", "sheet-dv-dialog", [DATA_VALIDATION, click('[data-dv-tab="error"]')]],
  ["데이터 유효성 검사 오류 메시지 경고 아이콘", "sheet-dv-dialog", [DATA_VALIDATION, click('[data-dv-tab="error"]'), wait("#sheet-dv-dialog[open]"), chooseShown("sheet-dv-dialog", "#sheet-dv-alert-select", "warning", 'svg[data-dv-alert-icon="warning"]')]],
  ["데이터 유효성 검사 오류 메시지 중지 아이콘", "sheet-dv-dialog", [DATA_VALIDATION, click('[data-dv-tab="error"]'), wait("#sheet-dv-dialog[open]"), chooseShown("sheet-dv-dialog", "#sheet-dv-alert-select", "stop", 'svg[data-dv-alert-icon="stop"]')]],
  ["데이터 유효성 검사 오류 메시지 정보 아이콘", "sheet-dv-dialog", [DATA_VALIDATION, click('[data-dv-tab="error"]'), wait("#sheet-dv-dialog[open]"), chooseShown("sheet-dv-dialog", "#sheet-dv-alert-select", "information", 'svg[data-dv-alert-icon="information"]')]],
  ["조건부 서식", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]')]],
  ["조건부 서식 새 규칙", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor")]],
  ["조건부 서식 새 규칙 데이터 막대", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "bar", '.dialog-row[data-cf-kinds="bar"]'),
  ]],
  ["조건부 서식 새 규칙 텍스트", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "text", '.dialog-row[data-cf-kinds="text"]'),
  ]],
  ["조건부 서식 새 규칙 상위", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "top", '.dialog-row[data-cf-kinds="top"]'),
  ]],
  ["조건부 서식 새 규칙 색조", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "scale", '.dialog-row[data-cf-kinds="scale"]'),
  ]],
  ["조건부 서식 새 규칙 아이콘 집합", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"),
  ]],
  ["조건부 서식 새 규칙 아이콘 집합 3Arrows", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Arrows", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3ArrowsGray", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3ArrowsGray", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Triangles", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Triangles", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 4ArrowsGray", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4ArrowsGray", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 3)]],
  ["조건부 서식 새 규칙 아이콘 집합 4Arrows", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4Arrows", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 3)]],
  ["조건부 서식 새 규칙 아이콘 집합 5ArrowsGray", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5ArrowsGray", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 4)]],
  ["조건부 서식 새 규칙 아이콘 집합 5Arrows", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5Arrows", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 4)]],
  ["조건부 서식 새 규칙 아이콘 집합 3TrafficLights1", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3TrafficLights1", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3TrafficLights2", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3TrafficLights2", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Signs", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Signs", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 4TrafficLights", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4TrafficLights", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 3)]],
  ["조건부 서식 새 규칙 아이콘 집합 4RedToBlack", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4RedToBlack", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 3)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Symbols", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Symbols", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Symbols2", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Symbols2", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Flags", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Flags", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 3Stars", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "3Stars", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 2)]],
  ["조건부 서식 새 규칙 아이콘 집합 4Rating", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4Rating", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 3)]],
  ["조건부 서식 새 규칙 아이콘 집합 5Rating", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5Rating", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 4)]],
  ["조건부 서식 새 규칙 아이콘 집합 5Quarters", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5Quarters", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 4)]],
  ["조건부 서식 새 규칙 아이콘 집합 5Boxes", "sheet-cf-dialog", [click('[data-studio-menu-cmd="sheet-mod-condfmt"]'), wait("#sheet-cf-dialog[open]"), click("#btn-sheet-cf-new"), shown("sheet-cf-dialog", "#sheet-cf-editor"), chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "icons", "#sheet-cf-icon-th .dialog-row"), chooseShown("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5Boxes", "#sheet-cf-icon-th .dialog-row"), shownCount("sheet-cf-dialog", "#sheet-cf-icon-th .dialog-row", 4)]],
  ["조건부 서식 새 규칙 수식", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "expr", '.dialog-row[data-cf-kinds="expr"]'),
  ]],
  ["조건부 서식 새 규칙 평균", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "average", '.dialog-row[data-cf-kinds="average"]'),
  ]],
  ["조건부 서식 새 규칙 중복", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "dup", '.dialog-row[data-cf-kinds="dup"]'),
  ]],
  ["조건부 서식 새 규칙 빈 셀", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "blanks", '.dialog-row[data-cf-kinds~="blanks"]'),
  ]],
  ["조건부 서식 새 규칙 날짜", "sheet-cf-dialog", [
    click('[data-studio-menu-cmd="sheet-mod-condfmt"]'),
    wait("#sheet-cf-dialog[open]"),
    click("#btn-sheet-cf-new"),
    shown("sheet-cf-dialog", "#sheet-cf-editor"),
    chooseShown("sheet-cf-dialog", "#sheet-cf-type-select", "period", '.dialog-row[data-cf-kinds="period"]'),
  ]],
  ["페이지 설정 페이지", "sheet-page-dialog", [PAGE_SETUP]],
  ["페이지 설정 여백", "sheet-page-dialog", [PAGE_SETUP, click('[data-sp-tab="margin"]')]],
  ["페이지 설정 머리글/바닥글", "sheet-page-dialog", [PAGE_SETUP, click('[data-sp-tab="headerfooter"]')]],
  ["페이지 설정 머리글/바닥글 짝수와 홀수", "sheet-page-dialog", [PAGE_SETUP, click('[data-sp-tab="headerfooter"]'), wait("#sheet-page-dialog[open]"), click("#sp-hf-odd-even"), shown("sheet-page-dialog", "#sp-hf-even-group")]],
  ["페이지 설정 머리글/바닥글 첫 페이지", "sheet-page-dialog", [PAGE_SETUP, click('[data-sp-tab="headerfooter"]'), wait("#sheet-page-dialog[open]"), click("#sp-hf-first-page"), shown("sheet-page-dialog", "#sp-hf-first-group")]],
  ["페이지 설정 머리글 편집", "sheet-hf-edit-dialog", [PAGE_SETUP, click('[data-sp-tab="headerfooter"]'), click("#sp-header-edit-btn")]],
  ["페이지 설정 머리글 그림 서식", "sheet-hf-picture-dialog", [HF_PICTURE_FORMAT]],
  ["페이지 설정 머리글 텍스트 서식", "sheet-hf-text-format-dialog", [HF_TEXT_FORMAT]],
  ["페이지 설정 시트", "sheet-page-dialog", [PAGE_SETUP, click('[data-sp-tab="sheet"]')]],
  ["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]],
  ["찾기 및 바꾸기 바꾸기 탭", "find-dialog", [click('[data-studio-menu-cmd="replace"]'), tab("find-dialog", "#find-tab-replace")]],
  ["행 높이", "sheet-size-dialog", [click('[data-sheet-act="row-height"]')]],
  ["열 너비", "sheet-size-dialog", [click('[data-sheet-act="col-width"]')]],
  ["시트 보호", "sheet-protect-dialog", [click('[data-sheet-act="sheet-protect"]')]],
  ["통합 문서 보호", "sheet-wb-protect-dialog", [click('[data-sheet-act="workbook-protect"]')]],
  ["정렬", "sheet-sort-dialog", [typeColumn, click('[data-sheet-act="sort-dialog"]')]],
  ["정렬 옵션", "sheet-sort-options-dialog", [typeColumn, click('[data-sheet-act="sort-dialog"]'), click("#btn-sheet-sort-option")]],
  ["선택하여 붙여넣기", "sheet-paste-dialog", [click('[data-sheet-paste="special"]')]],
  ["계열", "sheet-series-dialog", [click('[data-sheet-act="fill-series"]')]],
  ["이름 관리자", "sheet-names-dialog", [click('[data-sheet-act="name-manage"]')]],
  ["이동", "sheet-goto-dialog", [click('[data-sheet-act="goto"]')]],
  ["이동 옵션", "sheet-special-dialog", [click('[data-sheet-act="goto"]'), click("#btn-sheet-goto-special")]],
  ["부분합", "sheet-subtotal-dialog", [typeColumn, click('[data-sheet-act="subtotal"]')]],
  ["중복된 항목 제거", "sheet-table-dedupe-dialog", [typeColumn, click('[data-sheet-act="dedupe-dialog"]')]],
  ["텍스트 나누기", "sheet-text-columns-dialog", [typeColumn, click('[data-sheet-act="text-to-columns"]')]],
  ["통합", "sheet-consolidate-dialog", [typeColumn, click('[data-sheet-act="consolidate"]')]],
  ["스파크라인 만들기", "sheet-spark-dialog", [typeColumn, click('[data-sheet-act="spark-line"]')]],
  ["스파크라인 표식 색", "sheet-spark-markers-dialog", [typeColumn, makeSparkline, click('[data-spark-act="marker-colors"]')]],
  ["스파크라인 축·표시 옵션", "sheet-spark-opts-dialog", [typeColumn, makeSparkline, click('[data-spark-act="axis-opts"]')]],
  ["고급 필터", "sheet-advfilter-dialog", [typeColumn, click('[data-sheet-act="adv-filter"]')]],
  ["셀 스타일", "sheet-cellstyle-dialog", [click('[data-sheet-act="cell-styles"]')]],
  ["새 셀 스타일", "sheet-newcellstyle-dialog", [click('[data-sheet-act="cell-styles"]'), click("#btn-sheet-cellstyle-new")]],
  ["스타일 병합", "sheet-cellstyle-merge-dialog", [click('[data-sheet-act="cell-styles"]'), click("#btn-sheet-cellstyle-merge")]],
  ["목표값 찾기", "sheet-goalseek-dialog", [typeColumn, click('[data-sheet-act="goal-seek"]')]],
  ["목표값 찾기 상태", "sheet-goalseek-result-dialog", [openGoalSeekResult]],
  ["데이터 테이블", "sheet-datatable-dialog", [typeColumn, click('[data-sheet-act="data-table"]')]],
  ["시나리오 관리자", "sheet-scenario-dialog", [click('[data-sheet-act="scenario-manager"]')]],
  ["시나리오 편집", "sheet-scenario-edit-dialog", [click('[data-sheet-act="scenario-manager"]'), click("#btn-sheet-scenario-add")]],
  ["시나리오 병합", "sheet-scenario-merge-dialog", [click('[data-sheet-act="scenario-manager"]'), click("#btn-sheet-scenario-merge")]],
  ["시나리오 값", "sheet-scenario-values-dialog", [typeColumn, scenarioEditFilled, click("#btn-sheet-scenario-edit-ok")]],
  ["시나리오 요약", "sheet-scenario-summary-dialog", [typeColumn, scenarioEditFilled, click("#btn-sheet-scenario-edit-ok"), click("#btn-sheet-scenario-values-ok"), click("#btn-sheet-scenario-summary")]],
  ["해 찾기 매개 변수", "sheet-solver-dialog", [typeColumn, click('[data-sheet-act="solver"]')]],
  ["해 찾기 매개 변수 계산 중", "sheet-solver-dialog", [
    typeColumn,
    (page) => page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.sessionAction === "whatIf" && payload.op === "solve") {
        await new Promise((resolve) => setTimeout(resolve, 15000));
      }
      return route.continue();
    }),
    click('[data-sheet-act="solver"]'),
    wait("#sheet-solver-dialog[open]"),
    (page) => page.evaluate(() => {
      document.getElementById("sheet-solver-objective").value = "A1";
      const max = document.getElementById("sheet-solver-goal-max");
      if (max) max.checked = true;
      document.getElementById("sheet-solver-vars").value = "A2";
    }),
    click("#btn-sheet-solver-ok"),
    shown("sheet-solver-dialog", "#btn-sheet-solver-stop"),
  ]],
  ["해 찾기 옵션", "sheet-solver-options-dialog", [typeColumn, click('[data-sheet-act="solver"]'), click("#btn-sheet-solver-options")]],
  ["해 찾기 결과", "sheet-solver-result-dialog", [openSolverResult]],
  ["수식 계산", "sheet-evalformula-dialog", [typeFormulaCell("2"), click('[data-sheet-act="formula-eval"]')]],
  ["오류 검사", "sheet-errcheck-dialog", [typeFormulaCell("0"), click('[data-sheet-act="error-check"]')]],
  ["오류 검사 규칙", "sheet-errcheck-opts-dialog", [typeFormulaCell("0"), click('[data-sheet-act="error-check"]'), click("#btn-sheet-errcheck-options")]],
  ["조사식 창", "sheet-watch-dialog", [click('[data-sheet-act="watch-window"]')]],
  ["조사식 추가", "sheet-watch-add-dialog", [click('[data-sheet-act="watch-window"]'), click("#btn-sheet-watch-add")]],
  ["범위 편집 허용", "sheet-ranges-dialog", [click('[data-sheet-act="range-allow"]')]],
  ["새 범위 편집 허용", "sheet-range-edit-dialog", [click('[data-sheet-act="range-allow"]'), click("#btn-sheet-ranges-new")]],
  ["셀 삽입", "sheet-cell-shift-dialog", [click('[data-sheet-ctx="cell-insert"]')]],
  ["그룹", "sheet-group-dialog", [click('[data-sheet-act="group"]')]],
  ["시트 숨기기 취소", "sheet-tab-unhide-dialog", [click('[data-sheet-act="tab-insert"]'), click('[data-sheet-act="tab-hide"]'), click('[data-sheet-act="tab-unhide"]')]],
  ["이름 붙여넣기", "sheet-name-paste-dialog", [defineAndPasteName]],
  ["피벗 테이블", "sheet-pivot-dialog", [typeColumn, click('[data-studio-menu-cmd="sheet-mod-pivot"]')]],
  ["피벗 테이블 옵션 레이아웃 및 서식", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="layout"]')]],
  ["피벗 테이블 옵션 요약 및 필터", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="totals"]')]],
  ["피벗 테이블 옵션 표시", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="display"]')]],
  ["피벗 테이블 옵션 인쇄", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="print"]')]],
  ["피벗 테이블 옵션 데이터", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="data"]')]],
  ["피벗 테이블 옵션 대체 텍스트", "sheet-pivot-options-dialog", [openPivotOptions, click('[data-pivot-opt-tab="alt"]')]],
  ["사용자 지정 목록", "sheet-custom-lists-dialog", [openCustomLists]],
  ["사용자 지정 목록(옵션)", "sheet-custom-lists-dialog", [openGlobalCustomLists]],
  ["기본 레이아웃 편집", "sheet-opt-default-layout-dialog", [openDefaultLayout]],
  ["차트", "sheet-chart-dialog", [typeColumn, click('[data-studio-menu-cmd="insert-chart"]')]],
  ["차트 콤보", "sheet-chart-dialog", [typeColumn, click('[data-studio-menu-cmd="insert-chart"]'), wait("#sheet-chart-dialog[open]"), chooseShown("sheet-chart-dialog", "#sheet-chart-type", "combo", "#sheet-chart-combo-wrap")]],
  ["차트 데이터 편집", "sheet-chart-dialog", [
    typeColumn,
    click('[data-studio-menu-cmd="insert-chart"]'),
    wait("#sheet-chart-dialog[open]"),
    click("#btn-sheet-chart-ok"),
    wait("#sheet-chart-dialog[open]", { state: "hidden" }),
    (page) => page.waitForSelector("#sheet-chart-layer .sheet-chart-card"),
    (page) => page.evaluate(() => document.querySelector("#sheet-chart-layer .sheet-chart-card").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))),
    wait("#sheet-chart-dialog[open]"),
    shown("sheet-chart-dialog", "#btn-sheet-chart-delete"),
  ]],
  ["하이퍼링크", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]')]],
  ["하이퍼링크 화면 설명", "sheet-link-tip-dialog", [click('[data-studio-menu-cmd="insert-link"]'), click("#btn-sheet-link-tip-web")]],
  ["하이퍼링크 책갈피", "sheet-link-bookmark-dialog", [click('[data-studio-menu-cmd="insert-link"]'), click("#btn-sheet-link-bookmark")]],
  ["하이퍼링크 현재 문서 탭", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-tab-doc")]],
  ["하이퍼링크 새 문서", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-tab-new")]],
  ["하이퍼링크 전자 메일 탭", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-tab-email")]],
  ["하이퍼링크 장소 현재 폴더 탭", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-place-folder")]],
  ["하이퍼링크 장소 열어 본 웹 페이지 탭", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-place-pages")]],
  ["하이퍼링크 장소 최근에 사용한 파일 탭", "sheet-link-dialog", [click('[data-studio-menu-cmd="insert-link"]'), tab("sheet-link-dialog", "#sheet-link-place-files")]],
  ["하이퍼링크 편집", "sheet-link-dialog", [openSheetLinkEdit, shown("sheet-link-dialog", "#btn-sheet-link-remove")]],
  ["메모", "sheet-note-dialog", [click('[data-sheet-act="note-insert"]')]],
  ["메모 편집", "sheet-note-dialog", [
    (page) => page.click('#pane-sheet td[data-cell="A1"]'),
    click('[data-sheet-act="note-insert"]'),
    wait("#sheet-note-dialog[open]"),
    (page) => page.fill("#sheet-note-text", "메모 내용"),
    click("#btn-sheet-note-apply"),
    wait("#sheet-note-dialog[open]", { state: "hidden" }),
    wait('#pane-sheet td[data-cell="A1"][data-note]'),
    click('[data-sheet-act="note-insert"]'),
    wait("#sheet-note-dialog[open]"),
    shown("sheet-note-dialog", "#btn-sheet-note-delete"),
  ]],
  ["이름 정의", "sheet-name-edit-dialog", [click('[data-sheet-act="name-define"]')]],
  ["선택 영역에서 이름 만들기", "sheet-name-create-dialog", [typeColumn, (page) => page.click('#pane-sheet td[data-cell="A3"]', { modifiers: ["Shift"] }), click('[data-sheet-act="name-create"]')]],
  ["시트 이동/복사", "sheet-tab-move-dialog", [click('[data-sheet-act="tab-move-copy"]')]],
  ["조건 필터", "sheet-filter-dialog", CUSTOM_FILTER],
  ["표 만들기", "sheet-table-dialog", [typeColumn, click('[data-studio-menu-cmd="insert-table"]')]],
  ["표 크기 조정", "sheet-table-dialog", [...MAKE_TABLE, wait("#sheet-table-bar:not([hidden])"), press('[data-table-act="resize"]'), wait("#sheet-table-dialog[open]"), shown("sheet-table-dialog", "#sheet-table-range")]],
  ["표 서식", "sheet-table-format-dialog", [click('[data-sheet-act="table-format-gallery"]')]],
  ["슬라이서", "sheet-slicer-dialog", [...MAKE_TABLE, press('[data-table-act="slicer"]')]],
  ["새 표 스타일", "sheet-table-style-dialog", [...MAKE_TABLE, press("#btn-table-style"), press("[data-table-style-new]")]],
  ["새 표 스타일 줄무늬", "sheet-table-style-dialog", [...MAKE_TABLE, press("#btn-table-style"), press("[data-table-style-new]"), wait("#sheet-table-style-dialog[open]"), chooseShown("sheet-table-style-dialog", "#sheet-ts-element", "r1", "#sheet-ts-stripe-row")]],
  ["페이지 설정 머리글 그림 미리 보기", "sheet-hf-edit-dialog", [
    PAGE_SETUP,
    click('[data-sp-tab="headerfooter"]'),
    click("#sp-header-edit-btn"),
    wait("#sheet-hf-edit-dialog[open]"),
    async (page) => {
      await page.setInputFiles("#sp-hf-picture-file", {
        name: "hf.png",
        mimeType: "image/png",
        buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
      });
    },
    shown("sheet-hf-edit-dialog", "#sp-hf-picture-preview"),
  ]],
  ["그림", "sheet-image-dialog", [openPicture]],
  ["도형 삽입", "sheet-shape-dialog", [click('[data-studio-menu-cmd="insert-shape"]')]],
  ["도형 서식 편집", "sheet-shape-dialog", [
    click('[data-studio-menu-cmd="insert-shape"]'),
    wait("#sheet-shape-dialog[open]"),
    click("#btn-sheet-shape-apply"),
    wait("#sheet-shape-dialog[open]", { state: "hidden" }),
    (page) => page.waitForSelector("#sheet-shape-layer .sheet-shape-card"),
    (page) => page.evaluate(() => document.querySelector("#sheet-shape-layer .sheet-shape-card").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))),
    wait("#sheet-shape-dialog[open]"),
    shown("sheet-shape-dialog", "#btn-sheet-shape-delete"),
  ]],
  ["시트 선택 창", "sheet-select-dialog", [click('[data-sheet-act="select-pane"]')]],
  ["빠른 조건부 서식", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-greater"]')]],
  ["빠른 조건부 서식 범위", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-between"]'), shown("sheet-cfq-dialog", "#sheet-cfq-b-wrap")]],
  ["빠른 조건부 서식 텍스트", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-text"]'), shown("sheet-cfq-dialog", '[data-cfq-row="text"]')]],
  ["빠른 조건부 서식 날짜", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-date"]'), shown("sheet-cfq-dialog", '[data-cfq-row="period"]')]],
  ["빠른 조건부 서식 순위", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-top"]'), shown("sheet-cfq-dialog", '[data-cfq-row="n"]')]],
  ["빠른 조건부 서식 중복", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-dup"]'), shown("sheet-cfq-dialog", '[data-cfq-row="unique"]')]],
  ["빠른 조건부 서식 입력 지우기", "sheet-cfq-dialog", [
    typeColumn,
    click('[data-sheet-cf="quick-text"]'),
    wait("#sheet-cfq-dialog[open]"),
    (page) => page.fill("#sheet-cfq-text", "서울"),
    shown("sheet-cfq-dialog", "#btn-sheet-cfq-text-clear"),
  ]],
  ["빠른 조건부 서식 보다 작음", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-less"]'), wait("#sheet-cfq-dialog[open]"), shown("sheet-cfq-dialog", '[data-cfq-row="a"]')]],
  ["빠른 조건부 서식 같음", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-equal"]'), wait("#sheet-cfq-dialog[open]"), shown("sheet-cfq-dialog", '[data-cfq-row="a"]')]],
  ["빠른 조건부 서식 상위 10%", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-top-percent"]'), wait("#sheet-cfq-dialog[open]"), shown("sheet-cfq-dialog", '[data-cfq-row="n"]')]],
  ["빠른 조건부 서식 하위 10개 항목", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-bottom"]'), wait("#sheet-cfq-dialog[open]"), shown("sheet-cfq-dialog", '[data-cfq-row="n"]')]],
  ["빠른 조건부 서식 하위 10%", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-bottom-percent"]'), wait("#sheet-cfq-dialog[open]"), shown("sheet-cfq-dialog", '[data-cfq-row="n"]')]],
  ["빠른 조건부 서식 평균 초과", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-above"]'), wait("#sheet-cfq-dialog[open]"), attr("sheet-cfq-dialog", "#sheet-cfq-dialog", "data-cfq-kind", "above")]],
  ["빠른 조건부 서식 평균 미만", "sheet-cfq-dialog", [typeColumn, click('[data-sheet-cf="quick-below"]'), wait("#sheet-cfq-dialog[open]"), attr("sheet-cfq-dialog", "#sheet-cfq-dialog", "data-cfq-kind", "below")]],
  ["데이터 유효성 오류 알림", "sheet-dv-alert-dialog", [openDvAlert]],
  ["시트 삭제 확인", "sheet-tab-delete-dialog", [typeColumn, click('[data-sheet-act="tab-insert"]'), click('.sheet-tab-btn[data-sheet-tab="Sheet1"]'), click('[data-sheet-act="tab-delete"]')]],
  ["이름 삭제 확인", "sheet-name-delete-dialog", [openNameDelete]],
  ["시트 보호 알림", "sheet-protect-alert-dialog", [openProtectAlert]],
  ["시트 보호 해제 암호", "sheet-password-dialog", [openProtectPassword]],
  ["문서 속성", "doc-properties-dialog", [click('[data-studio-menu-cmd="doc-properties"]')]],
  ["문서 암호화", "office-password-dialog", [click('[data-studio-menu-cmd="doc-encrypt"]')]],
  ["문서 암호화 기존 암호", "office-password-dialog", [
    click('[data-studio-menu-cmd="doc-encrypt"]'),
    wait("#office-password-dialog[open]"),
    (page) => page.fill("#office-pwd-input", "secret-1234"),
    (page) => page.fill("#office-pwd-confirm", "secret-1234"),
    click("#btn-office-pwd-ok"),
    wait("#office-password-dialog[open]", { state: "hidden" }),
    click('[data-studio-menu-cmd="doc-encrypt"]'),
    wait("#office-password-dialog[open]"),
    shown("office-password-dialog", "#btn-office-pwd-clear"),
  ]],
  ["시트 배경", "sheet-bg-dialog", [click('[data-sheet-act="page-background"]')]],
  ["시트 테마", "sheet-theme-dialog", [click('[data-sheet-act="sheet-theme"]'), click("#eo-theme-popup .eo-theme-popup-options")]],
  ["피벗 차트", "sheet-pivot-chart-dialog", [openPivotChart]],
  ["피벗 차트 필드 필터", "sheet-pchart-filter-dialog", [openPivotChartFilter]],
  ["예측 시트", "sheet-forecast-dialog", [typeColumn, click('[data-sheet-act="forecast-sheet"]')]],
  ["데이터 분석", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]')]],
  ["데이터 분석 난수 생성 균등", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "uniform", "#sheet-analysis-row-rand-p2")]],
  ["데이터 분석 난수 생성 정규", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "normal", "#sheet-analysis-row-rand-p2")]],
  ["데이터 분석 난수 생성 베르누이", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "bernoulli", "#sheet-analysis-row-rand-p1"), hidden("sheet-analysis-dialog", "#sheet-analysis-row-rand-p2")]],
  ["데이터 분석 난수 생성 이항", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "binomial", "#sheet-analysis-row-rand-p2")]],
  ["데이터 분석 난수 생성 푸아송", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "poisson", "#sheet-analysis-row-rand-p1"), hidden("sheet-analysis-dialog", "#sheet-analysis-row-rand-p2")]],
  ["데이터 분석 난수 생성 패턴", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "patterned", "#sheet-analysis-row-rand-p3")]],
  ["데이터 분석 난수 생성 불연속", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "discrete", "#sheet-analysis-row-input1"), hidden("sheet-analysis-dialog", "#sheet-analysis-row-rand-p1")]],
  ["데이터 분석 표본 추출 난수", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "sampling", "#sheet-analysis-row-sample-method"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-sample-method", "random", "#sheet-analysis-row-sample-count")]],
  ["데이터 분석 표본 추출 주기적", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "sampling", "#sheet-analysis-row-sample-method"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-sample-method", "periodic", "#sheet-analysis-row-interval")]],
  ["데이터 분석 회귀", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "regression", "#sheet-analysis-row-input2")]],
  ["데이터 분석 출력 범위", "sheet-analysis-dialog", [typeColumn, click('[data-sheet-act="data-analysis"]'), wait("#sheet-analysis-dialog[open]"), chooseShown("sheet-analysis-dialog", "#sheet-analysis-output-mode", "range", "#sheet-analysis-row-outrange")]],
  ...ANALYSIS_TOOL_STEPS.map(([name, tool, revealed]) => [name, "sheet-analysis-dialog", [
    typeColumn,
    click('[data-sheet-act="data-analysis"]'),
    wait("#sheet-analysis-dialog[open]"),
    chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", tool, revealed),
  ]]),
  ["시트 옵션 일반", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]')]],
  ["시트 옵션 수식", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="formulas"]')]],
  ["시트 옵션 데이터", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="data"]')]],
  ["시트 옵션 언어 교정", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="proofing"]')]],
  ["시트 옵션 저장", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="save"]')]],
  ["시트 옵션 접근성", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="accessibility"]')]],
  ["시트 옵션 고급", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="advanced"]')]],
  ["시트 옵션 리본 사용자 지정", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="ribbon"]')]],
  ["시트 옵션 빠른 실행 도구 모음", "sheet-options-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="quick"]')]],
  ["리본 이름 바꾸기", "ribbon-rename-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]'), click('[data-sheet-opt-tab="ribbon"]'), click("#sheet-opt-ribbon-new-tab"), click("#sheet-opt-ribbon-rename")]],
  ["함수 삽입", "sheet-fn-dialog", [click('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="data-fn-browser"]')]],
];

/** Loads a two-row CSV into the mail merge dialog so the recipient, navigation and finish rows appear. */
async function loadMailMergeCsv(page) {
  await DOC_MENU("doc-mod-mailmerge")(page);
  await page.waitForSelector("#doc-mailmerge-dialog[open]");
  await page.evaluate(() => {
    const input = document.getElementById("doc-mailmerge-file-input");
    const dt = new DataTransfer();
    dt.items.add(new File(["성명,기관명\n김철수,컨소르스\n이영희,한빛"], "sample.csv", { type: "text/csv" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForSelector("#doc-mm-finish-row:not([hidden])");
}

/** A link in the first paragraph, selected, so the hyperlink dialog opens to edit it with its remove button. */
const docLinkEdit = (href, text) => async (page) => {
  await page.waitForFunction(() => Boolean(window.__CONSORSOFFICE_DOC_RUNS_UI__));
  await page.evaluate(([address, label]) => {
    const editor = document.getElementById("doc-editor");
    const p = editor.querySelector("p") ?? editor.appendChild(document.createElement("p"));
    p.replaceChildren();
    const a = document.createElement("a");
    a.setAttribute("href", address);
    a.dataset.eoLink = "1";
    a.textContent = label;
    p.appendChild(a);
    const range = document.createRange();
    range.selectNodeContents(a);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.focus();
  }, [href, text]);
  await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-link"]').click());
};

/** Some text with a selection in the document, so the font dialog opens on a run. */
async function selectDocText(page) {
  await page.click("#doc-editor p");
  await page.keyboard.type("가나다라 AaBb");
  await page.keyboard.press("Shift+Home");
}

/** A clipboard with HTML, text and a picture, for the paste dialogs (the page cannot read the system's in a test run). */
async function stubClipboard(page) {
  await page.evaluate(() => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const blobs = { "text/html": new Blob(["<p><b>굵게</b> 글</p>"], { type: "text/html" }), "text/plain": new Blob(["굵게 글"], { type: "text/plain" }), "image/png": new Blob([png], { type: "image/png" }) };
    const item = { types: Object.keys(blobs), getType: async (type) => blobs[type] };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read: async () => [item], readText: async () => "굵게 글" } });
  });
}

const FONT_DIALOG = click('[data-studio-menu-cmd="font-dialog"]');
const DOC_MENU = (cmd) => click(`[data-studio-menu-cmd="${cmd}"]`);

/** Headings with a table of contents already in the document, so the TOC update option dialog opens. */
async function makeToc(page) {
  await page.evaluate(() => {
    const editor = document.getElementById("doc-editor");
    editor.replaceChildren();
    const heading = document.createElement("h1");
    heading.textContent = "개요";
    editor.appendChild(heading);
    const sub = document.createElement("h2");
    sub.textContent = "배경";
    editor.appendChild(sub);
    window.__CONSORSOFFICE_DOC_TOC__.applyToc(editor, 3);
  });
}

/** The document window as the Pages window (the flavor of an opened `.pages` file), for the commands only that window has. */
const asPagesWindow = (page) => page.evaluate(() => {
  document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
});

/** A two-by-two table with the caret in its first cell, so the table dialogs have a table to act on. */
async function pasteTable(page) {
  await page.click("#doc-editor p");
  await page.keyboard.type("앞");
  await paste(page, { "text/html": "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>", "text/plain": "a\tb\nc\td" });
  await page.waitForSelector("#doc-editor table td");
  await page.click("#doc-editor table tr:first-child td:first-child");
}

/** A 1x1 image in the document, selected without opening the size dialog. */
async function pasteImageOnly(page) {
  await page.click("#doc-editor p");
  await page.keyboard.type("앞");
  const gif1x1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  await paste(page, { "text/html": `<p><img src="data:image/gif;base64,${gif1x1}"></p>`, "text/plain": "" });
  await page.waitForSelector("#doc-editor img.doc-inline-image");
  await page.click("#doc-editor img.doc-inline-image");
}

/** A 1x1 image in the document, opened for its size through a double click. */
async function pasteImage(page) {
  await page.click("#doc-editor p");
  await page.keyboard.type("앞");
  const gif1x1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  await paste(page, { "text/html": `<p><img src="data:image/gif;base64,${gif1x1}"></p>`, "text/plain": "" });
  await page.waitForSelector("#doc-editor img.doc-inline-image");
  await page.evaluate(() => document.querySelector("#doc-editor img.doc-inline-image").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
}

// A citation field in the first paragraph, clicked so the `인용 편집` button shows, and the button pressed to open its dialog.
async function openCitationEdit(page) {
  await page.evaluate(() => {
    const editor = document.getElementById("doc-editor");
    const p = editor.querySelector("p") ?? editor.appendChild(document.createElement("p"));
    const span = document.createElement("span");
    span.className = "eo-field-code";
    span.dataset.eoFieldCode = "CITATION Smi20 \\l 1042";
    span.setAttribute("contenteditable", "false");
    span.textContent = "(Smith, 2020)";
    p.textContent = "";
    p.appendChild(span);
  });
  await page.click("#doc-editor .eo-field-code");
  await page.waitForSelector("#doc-cite-edit-fab:not([hidden])");
  await page.click("#doc-cite-edit-fab");
}

export const DOC_DIALOGS = [
  ["글꼴 글꼴 탭", "doc-font-dialog", [selectDocText, FONT_DIALOG]],
  ["글꼴 고급 탭", "doc-font-dialog", [selectDocText, FONT_DIALOG, click("#doc-font-tab-advanced")]],
  ["용지 설정", "doc-page-setup-dialog", [click('[data-studio-menu-cmd="layout-paper"]')]],
  ["레이아웃 설정", "doc-layout-settings-dialog", [click('.eo-ribbon-tab[data-ribbon-tab="layout"]'), click('.eo-ribbon-btn[aria-label="레이아웃 설정"]')]],
  ["클립아트", "doc-clipart-dialog", [click('.eo-ribbon-tab[data-ribbon-tab="insert"]'), click('.eo-ribbon-btn[aria-label="클립아트"]')]],
  ["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]],
  ["찾기 및 바꾸기 바꾸기 탭", "find-dialog", [click('[data-studio-menu-cmd="replace"]'), tab("find-dialog", "#find-tab-replace")]],
  ["목차", "doc-toc-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]')]],
  ["목차 색인 탭", "doc-toc-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click('#doc-toc-tab-index')]],
  ["목차 그림 목차 탭", "doc-toc-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click('#doc-toc-tab-figures')]],
  ["목차 관련 근거 목차 탭", "doc-toc-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click('#doc-toc-tab-authorities')]],
  ["목차 옵션", "doc-toc-options-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click("#btn-doc-toc-options")]],
  ["목차 스타일", "doc-toc-style-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click("#btn-doc-toc-modify")]],
  ["그림 목차 옵션", "doc-toc-fig-options-dialog", [click('[data-studio-menu-cmd="doc-mod-toc"]'), click('#doc-toc-tab-figures'), click("#btn-doc-toc-fig-options")]],
  ["목차 업데이트", "doc-toc-update-dialog", [makeToc, DOC_MENU("doc-mod-toc-update")]],
  ["문서 통계", "doc-stats-dialog", [click('[data-studio-menu-cmd="review-stats"]')]],
  ["기호", "symbol-picker-dialog", [click('[data-studio-menu-cmd="mod-symbol"]')]],
  ["단락 들여쓰기 및 간격 탭", "doc-paragraph-dialog", [choose("#doc-linespacing-select", "options")]],
  ["단락 줄 및 페이지 나누기 탭", "doc-paragraph-dialog", [choose("#doc-linespacing-select", "options"), click("#doc-para-tab-breaks")]],
  ["편지 병합", "doc-mailmerge-dialog", [click('[data-studio-menu-cmd="doc-mod-mailmerge"]')]],
  ["편지 병합 데이터 원본", "doc-mailmerge-dialog", [loadMailMergeCsv, shown("doc-mailmerge-dialog", "#doc-mailmerge-recipients"), shown("doc-mailmerge-dialog", "#btn-doc-mailmerge-all"), shown("doc-mailmerge-dialog", "#doc-mm-finish-row")]],
  ["편지 병합 데이터 원본 다중 시트", "doc-mailmerge-dialog", [
    DOC_MENU("doc-mod-mailmerge"),
    wait("#doc-mailmerge-dialog[open]"),
    (page) => page.setInputFiles("#doc-mailmerge-file-input", {
      name: "recipients.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: MULTI_SHEET_XLSX(),
    }),
    shown("doc-mailmerge-dialog", "#doc-mailmerge-sheet-row"),
    shown("doc-mailmerge-dialog", "#doc-mailmerge-sheet"),
  ]],
  ["편지 병합 결과 미리 보기", "doc-mailmerge-dialog", [loadMailMergeCsv, click("#btn-doc-mailmerge-preview"), shown("doc-mailmerge-dialog", "#doc-mailmerge-preview")]],
  ["새 문서로 병합", "doc-mailmerge-finish-dialog", [
    DOC_MENU("doc-mod-mailmerge"),
    wait("#doc-mailmerge-dialog[open]"),
    (page) => page.evaluate(() => {
      const input = document.getElementById("doc-mailmerge-file-input");
      const dt = new DataTransfer();
      dt.items.add(new File(["성명,기관명\n김철수,컨소르스\n이영희,한빛"], "sample.csv", { type: "text/csv" }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }),
    wait("#doc-mm-finish-row:not([hidden])"),
    click("#btn-doc-mailmerge-finish-edit"),
    wait("#doc-mailmerge-finish-dialog[open]"),
  ]],
  ["병합 값 입력", "doc-mailmerge-input-dialog", [
    (page) => page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      const p = document.createElement("p");
      p.textContent = "{{ASK:메모|메모|기본}} {{성명}}";
      editor.replaceChildren(p);
    }),
    DOC_MENU("doc-mod-mailmerge"),
    wait("#doc-mailmerge-dialog[open]"),
    (page) => page.evaluate(() => {
      const input = document.querySelector("#doc-mailmerge-rows .doc-mm-val");
      if (input) input.value = "김철수";
    }),
    click("#btn-doc-mailmerge-apply"),
    wait("#doc-mailmerge-input-dialog[open]"),
  ]],
  ["메모", "doc-comment-dialog", [click('[data-studio-menu-cmd="review-comment"]')]],
  ["차트", "doc-chart-dialog", [click('[data-studio-menu-cmd="insert-chart"]')]],
  ["차트 편집", "doc-chart-dialog", [
    click('[data-studio-menu-cmd="insert-chart"]'),
    wait("#doc-chart-dialog[open]"),
    click("#btn-doc-chart-ok"),
    wait("#doc-chart-dialog[open]", { state: "hidden" }),
    (page) => page.waitForSelector("#doc-editor figure.eo-doc-chart"),
    (page) => page.evaluate(() => document.querySelector("#doc-editor figure.eo-doc-chart").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }))),
    wait("#doc-chart-dialog[open]"),
    shown("doc-chart-dialog", "#btn-doc-chart-delete"),
  ]],
  ["하이퍼링크", "doc-link-dialog", [selectDocText, DOC_MENU("insert-link")]],
  ["하이퍼링크 현재 문서 탭", "doc-link-dialog", [selectDocText, DOC_MENU("insert-link"), click("#doc-link-tab-current")]],
  ["하이퍼링크 전자 메일 탭", "doc-link-dialog", [selectDocText, DOC_MENU("insert-link"), click("#doc-link-tab-email")]],
  ["하이퍼링크 편집", "doc-link-dialog", [docLinkEdit("https://example.com/guide", "안내 링크"), wait("#doc-link-dialog[open]"), shown("doc-link-dialog", "#btn-doc-link-remove")]],
  ["하이퍼링크 편집 현재 문서 탭", "doc-link-dialog", [docLinkEdit("#개요", "개요"), wait("#doc-link-dialog[open]"), shown("doc-link-dialog", "#btn-doc-link-remove"), selected("doc-link-dialog", "#doc-link-tab-current")]],
  ["하이퍼링크 편집 전자 메일 탭", "doc-link-dialog", [docLinkEdit("mailto:team@example.com", "메일"), wait("#doc-link-dialog[open]"), shown("doc-link-dialog", "#btn-doc-link-remove"), selected("doc-link-dialog", "#doc-link-tab-email")]],
  ["표 속성", "doc-table-props-dialog", [pasteTable, DOC_MENU("table-cell-props")]],
  ["표 속성 행 및 열 탭", "doc-table-props-dialog", [pasteTable, DOC_MENU("table-cell-props"), click("#doc-tp-tab-rows")]],
  ["표 속성 셀 탭", "doc-table-props-dialog", [pasteTable, DOC_MENU("table-cell-props"), click("#doc-tp-tab-cell")]],
  ["표 속성 대체 텍스트 탭", "doc-table-props-dialog", [pasteTable, DOC_MENU("table-cell-props"), click("#doc-tp-tab-alt")]],
  ["셀 테두리", "doc-cell-border-dialog", [pasteTable, DOC_MENU("table-border-bg")]],
  ["셀 배경", "doc-cell-border-dialog", [pasteTable, DOC_MENU("table-border-bg"), click('[data-doc-cb-tab="bg"]')]],
  ["그림 크기", "doc-image-size-dialog", [pasteImage]],
  ["페이지 설정 여백 탭", "doc-page-setup-dialog", [click('[data-studio-menu-cmd="layout-paper"]'), click("#doc-ps-tab-margins")]],
  ["페이지 설정 용지 탭", "doc-page-setup-dialog", [click('[data-studio-menu-cmd="layout-paper"]'), click("#doc-ps-tab-paper")]],
  ["페이지 설정 레이아웃 탭", "doc-page-setup-dialog", [click('[data-studio-menu-cmd="layout-paper"]'), click("#doc-ps-tab-layout")]],
  ["페이지 설정 문자 수/줄 수 탭", "doc-page-setup-dialog", [click('[data-studio-menu-cmd="layout-paper"]'), click("#doc-ps-tab-grid")]],
  ["그리드 설정", "doc-drawing-grid-dialog", [click('[data-studio-menu-cmd="layout-paper"]'), click("#doc-ps-tab-grid"), click("#btn-doc-ps-gridlines")]],
  ["날짜 및 시간", "doc-datetime-dialog", [selectDocText, DOC_MENU("insert-datetime")]],
  ["필드", "doc-field-dialog", [selectDocText, DOC_MENU("insert-field")]],
  ["필드 코드", "doc-field-dialog", [selectDocText, DOC_MENU("insert-field"), wait("#doc-field-dialog[open]"), click("#btn-doc-fld-codes"), shown("doc-field-dialog", "#doc-fld-code-pane")]],
  ["각주 및 미주", "doc-note-dialog", [selectDocText, DOC_MENU("mod-footnote")]],
  ["책갈피", "doc-bookmark-dialog", [selectDocText, DOC_MENU("insert-bookmark")]],
  ["상호 참조", "doc-xref-dialog", [selectDocText, DOC_MENU("insert-xref")]],
  ["캡션", "doc-caption-dialog", [selectDocText, DOC_MENU("insert-caption")]],
  ["캡션 새 레이블", "doc-caption-label-dialog", [selectDocText, DOC_MENU("insert-caption"), click("#btn-doc-cap-new-label")]],
  ["그림 목차", "doc-figures-dialog", [selectDocText, DOC_MENU("insert-figures")]],
  ["색인 항목 표시", "doc-xe-dialog", [selectDocText, DOC_MENU("index-mark")]],
  ["색인", "doc-index-dialog", [DOC_MENU("index-insert")]],
  ["인용 삽입", "doc-cite-dialog", [selectDocText, DOC_MENU("insert-citation")]],
  ["원본 만들기", "doc-source-dialog", [selectDocText, DOC_MENU("insert-citation"), click("#btn-doc-cite-new")]],
  ["원본 관리자", "doc-sources-dialog", [DOC_MENU("cite-manage")]],
  ["새 자리 표시자 추가", "doc-placeholder-dialog", [selectDocText, DOC_MENU("cite-placeholder")]],
  ["인용 편집", "doc-cite-edit-dialog", [openCitationEdit]],
  ["참고 문헌", "doc-bib-dialog", [selectDocText, DOC_MENU("bibliography-gallery")]],
  ["WordArt", "doc-wa-gallery", [selectDocText, DOC_MENU("insert-wordart")]],
  ["새 다단계 목록 정의", "doc-multilevel-dialog", [selectDocText, DOC_MENU("para-multilevel-list")]],
  ["문서 속성", "doc-properties-dialog", [DOC_MENU("doc-properties")]],
  ["줄 번호", "doc-linenumbers-dialog", [DOC_MENU("layout-linenumbers")]],
  ["인쇄된 워터마크", "doc-watermark-dialog", [DOC_MENU("layout-watermark")]],
  ["텍스트를 표로 변환", "doc-table-convert-dialog", [selectDocText, DOC_MENU("table-from-text")]],
  ["표를 텍스트로 변환", "doc-table-convert-dialog", [pasteTable, DOC_MENU("table-to-text")]],
  ["텍스트를 표로 변환 기타 구분", "doc-table-convert-dialog", [selectDocText, DOC_MENU("table-from-text"), wait("#doc-table-convert-dialog[open]"), chooseShown("doc-table-convert-dialog", "#doc-tc-sep", "other", "#doc-tc-other-row")]],
  ["단", "doc-columns-dialog", [DOC_MENU("layout-columns")]],
  ["탭", "doc-tabs-dialog", [selectDocText, DOC_MENU("para-tabs")]],
  ["테두리 및 음영 테두리 탭", "doc-para-border-dialog", [selectDocText, DOC_MENU("format-borders")]],
  ["테두리 및 음영 음영 탭", "doc-para-border-dialog", [selectDocText, DOC_MENU("format-borders"), click('[data-pb-tab="shade"]')]],
  ["테두리 및 음영 페이지 테두리 탭", "doc-para-border-dialog", [DOC_MENU("layout-page-border")]],
  ["테두리 옵션", "doc-para-option-dialog", [selectDocText, DOC_MENU("format-borders"), click("#doc-pb-options-toggle")]],
  ["페이지 테두리 옵션", "doc-page-border-option-dialog", [DOC_MENU("layout-page-border"), click("#doc-pg-options-toggle")]],
  ["페이지 색", "doc-page-color-dialog", [DOC_MENU("layout-page-color")]],
  ["페이지 색 그림 탭", "doc-page-color-dialog", [DOC_MENU("layout-page-color"), tab("doc-page-color-dialog", "#doc-pc-tab-picture")]],
  ["페이지 색 그라데이션 탭", "doc-page-color-dialog", [DOC_MENU("layout-page-color"), tab("doc-page-color-dialog", "#doc-pc-tab-gradient")]],
  ["페이지 색 질감 탭", "doc-page-color-dialog", [DOC_MENU("layout-page-color"), tab("doc-page-color-dialog", "#doc-pc-tab-texture")]],
  ["페이지 색 패턴 탭", "doc-page-color-dialog", [DOC_MENU("layout-page-color"), tab("doc-page-color-dialog", "#doc-pc-tab-pattern")]],
  ["색 선택", "doc-color-select-dialog", [DOC_MENU("layout-page-color"), click("#doc-pc-color-host [data-color-toggle]"), (page) => page.evaluate(() => [...document.querySelectorAll("#doc-pc-color-palette .sb-hl-palette-actions button")].find((b) => b.textContent === "다른 색…")?.click())]],
  ["옵션 일반 탭", "doc-options-dialog", [DOC_MENU("doc-options")]],
  ["옵션 표시 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="display"]')]],
  ["옵션 언어 교정 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="proofing"]')]],
  ["옵션 저장 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="save"]')]],
  ["옵션 언어 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="language"]')]],
  ["옵션 표시 언어 설치", "doc-opt-display-add-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="language"]'), click("#btn-doc-opt-display-add")]],
  ["옵션 작성 언어 추가", "doc-opt-authoring-add-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="language"]'), click("#btn-doc-opt-authoring-add")]],
  ["옵션 접근성 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="accessibility"]')]],
  ["옵션 고급 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="advanced"]')]],
  ["옵션 리본 사용자 지정 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="ribbon"]')]],
  ["옵션 리본 이름 바꾸기", "doc-opt-ribbon-rename-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="ribbon"]'), click("#btn-doc-opt-ribbon-new-tab"), click("#btn-doc-opt-ribbon-new-group"), click("#btn-doc-opt-ribbon-rename")]],
  ["옵션 키보드 사용자 지정", "doc-opt-kbd-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="ribbon"]'), click("#btn-doc-opt-ribbon-shortcuts")]],
  ["옵션 빠른 실행 도구 모음 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="quick"]')]],
  ["옵션 빠른 실행 명령 수정", "doc-opt-quick-modify-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="quick"]'), click('#doc-opt-quick-commands [data-quick-cmd-key="save"]'), click("#btn-doc-opt-quick-modify")]],
  ["옵션 보안 센터 탭", "doc-options-dialog", [DOC_MENU("doc-options"), click('[data-opt-tab="trust"]')]],
  ["문서 선택 창", "doc-select-dialog", [DOC_MENU("doc-obj-select-pane")]],
  ["도형으로 마스크", "doc-mask-shape-dialog", [asPagesWindow, DOC_MENU("image-mask-shape")]],
  ["Pages 도구 막대 사용자화", "pages-toolbar-custom-dialog", [asPagesWindow, click('[data-pages-toolbar-customize="true"]')]],
  ["엔진 일치 미리보기", "engine-preview-dialog", [click('[data-engine-preview-open="true"]')]],
  ["문서 디자인", "doc-design-dialog", [DOC_MENU("doc-design"), click("#eo-theme-popup .eo-theme-popup-options")]],
  ["편집 제한", "doc-restrict-dialog", [DOC_MENU("doc-restrict-editing")]],
  ["봉투 및 레이블", "doc-envelope-label-dialog", [DOC_MENU("doc-envelopes")]],
  ["봉투 옵션", "doc-envelope-options-dialog", [
    DOC_MENU("doc-envelopes"),
    wait("#doc-envelope-label-dialog[open]"),
    click("#btn-doc-env-lbl-options"),
    wait("#doc-envelope-options-dialog[open]"),
  ]],
  ["봉투 인쇄 옵션", "doc-envelope-options-dialog", [
    DOC_MENU("doc-envelopes"),
    wait("#doc-envelope-label-dialog[open]"),
    click("#btn-doc-env-feed-open"),
    wait("#doc-envelope-options-dialog[open]"),
  ]],
  ["레이블", "doc-envelope-label-dialog", [DOC_MENU("doc-labels")]],
  ["레이블 옵션", "doc-label-options-dialog", [
    DOC_MENU("doc-labels"),
    wait("#doc-envelope-label-dialog[open]"),
    click("#btn-doc-env-lbl-options"),
    wait("#doc-label-options-dialog[open]"),
  ]],
  ["레이블 세부 정보", "doc-label-details-dialog", [
    DOC_MENU("doc-labels"),
    wait("#doc-envelope-label-dialog[open]"),
    click("#btn-doc-env-lbl-options"),
    wait("#doc-label-options-dialog[open]"),
    click("#btn-doc-lbl-opt-new"),
    wait("#doc-label-details-dialog[open]"),
  ]],
  ["주소 블록", "doc-address-block-dialog", [DOC_MENU("doc-address-block")]],
  ["필드 일치", "doc-match-fields-dialog", [
    DOC_MENU("doc-address-block"),
    wait("#doc-address-block-dialog[open]"),
    click("#btn-doc-addr-match"),
    wait("#doc-match-fields-dialog[open]"),
  ]],
  ["인사말", "doc-greeting-dialog", [DOC_MENU("doc-greeting-line")]],
  ["병합 규칙", "doc-mail-rules-dialog", [DOC_MENU("doc-mail-rules")]],
  ["병합 규칙 질문하기", "doc-mail-rules-dialog", [DOC_MENU("doc-mail-rules"), wait("#doc-mail-rules-dialog[open]"), chooseShown("doc-mail-rules-dialog", "#doc-rule-kind", "ask", "#doc-rule-prompt-row")]],
  ["병합 규칙 채우기", "doc-mail-rules-dialog", [DOC_MENU("doc-mail-rules"), wait("#doc-mail-rules-dialog[open]"), chooseShown("doc-mail-rules-dialog", "#doc-rule-kind", "fill", "#doc-rule-default-row")]],
  ["병합 규칙 책갈피 설정", "doc-mail-rules-dialog", [DOC_MENU("doc-mail-rules"), wait("#doc-mail-rules-dialog[open]"), chooseShown("doc-mail-rules-dialog", "#doc-rule-kind", "setbookmark", "#doc-rule-bookmark-text-row")]],
  ["병합 규칙 병합 레코드", "doc-mail-rules-dialog", [DOC_MENU("doc-mail-rules"), wait("#doc-mail-rules-dialog[open]"), chooseShown("doc-mail-rules-dialog", "#doc-rule-kind", "mergerec", "#doc-rule-format-row")]],
  ["선택하여 붙여넣기", "doc-paste-special-dialog", [stubClipboard, DOC_MENU("paste-special")]],
  ["드롭 캡", "doc-dropcap-dialog", [selectDocText, DOC_MENU("insert-dropcap-options")]],
  ["스타일", "doc-styles-dialog", [selectDocText, DOC_MENU("format-styles")]],
  ["새 스타일 만들기", "doc-style-edit-dialog", [selectDocText, DOC_MENU("format-styles"), click("#btn-doc-styles-new")]],
  ["새 스타일 단락 패널", "doc-style-edit-dialog", [selectDocText, DOC_MENU("format-styles"), wait("#doc-styles-dialog[open]"), click("#btn-doc-styles-new"), wait("#doc-style-edit-dialog[open]"), click("#btn-doc-st-format"), click('[data-st-format-action="paragraph"]'), shown("doc-style-edit-dialog", "#doc-st-para-panel")]],
  ["스타일 언어", "doc-st-language-dialog", [selectDocText, DOC_MENU("format-styles"), click("#btn-doc-styles-new"), click("#btn-doc-st-format"), click('[data-st-format-action="language"]')]],
  ["스타일 프레임", "doc-st-frame-dialog", [selectDocText, DOC_MENU("format-styles"), click("#btn-doc-styles-new"), click("#btn-doc-st-format"), click('[data-st-format-action="frame"]')]],
  ["스타일 번호 매기기", "doc-st-numbering-dialog", [selectDocText, DOC_MENU("format-styles"), click("#btn-doc-styles-new"), click("#btn-doc-st-format"), click('[data-st-format-action="numbering"]')]],
  ["스타일 바로 가기 키", "doc-st-shortcut-dialog", [selectDocText, DOC_MENU("format-styles"), click("#btn-doc-styles-new"), click("#btn-doc-st-format"), click('[data-st-format-action="shortcut"]')]],
  ["수식", "doc-math-dialog", [(page) => page.evaluate(() => { void window.__CONSORSOFFICE_DOC_MATH_EDIT__.openFor(document, "", () => {}); })]],
  ["잉크 수식", "doc-math-ink-dialog", [selectDocText, DOC_MENU("insert-equation-ink")]],
  ["텍스트 상자 도형 서식", "slide-fmt-dialog", [selectDocText, DOC_MENU("insert-textbox"), DOC_MENU("format-textbox")]],
  ["문서 비교", "doc-compare-dialog", [DOC_MENU("doc-compare")]],
  ["회전", "doc-rotate-dialog", [pasteImageOnly, DOC_MENU("image-rotate-free")]],
  ["하이픈 넣기", "doc-hyphenation-dialog", [DOC_MENU("layout-hyphen-options")]],
  ["서식 파일로 새로 만들기", "doc-template-dialog", [DOC_MENU("doc-template-new")]],
  ["서식 파일로 새로 만들기 나의 템플릿", "doc-template-dialog", [
    shellMock("template"),
    DOC_MENU("doc-template-new"),
    wait("#doc-template-dialog[open]"),
    shown("doc-template-dialog", '#doc-template-list .doc-template-card[data-template-id^="user:"]'),
    click('#doc-template-list .doc-template-card[data-template-id^="user:"]'),
    shown("doc-template-dialog", "#btn-doc-template-delete"),
  ]],
  ["템플릿으로 별도 저장", "pages-template-dialog", [asPagesWindow, DOC_MENU("pages-template-save")]],
  ["양식 컨트롤", "doc-form-dialog", [selectDocText, DOC_MENU("insert-form-control")]],
  ["양식 컨트롤 드롭다운 목록 탭", "doc-form-dialog", [selectDocText, DOC_MENU("insert-form-control"), tab("doc-form-dialog", "#doc-form-tab-dropdown")]],
  ["양식 컨트롤 텍스트 입력 탭", "doc-form-dialog", [selectDocText, DOC_MENU("insert-form-control"), tab("doc-form-dialog", "#doc-form-tab-text")]],
  ["양식 컨트롤 편집", "doc-form-dialog", [
    selectDocText,
    DOC_MENU("insert-form-control"),
    wait("#doc-form-dialog[open]"),
    click("#btn-doc-form-ok"),
    wait("#doc-form-dialog[open]", { state: "hidden" }),
    (page) => page.evaluate(() => {
      const span = document.querySelector("#doc-editor .eo-form-ctrl");
      if (!span) throw new Error("missing form control after insert");
      span.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    }),
    wait("#doc-form-dialog[open]"),
    shown("doc-form-dialog", "#btn-doc-form-delete"),
  ]],
  ["텍스트 효과", "doc-textfx-dialog", [selectDocText, FONT_DIALOG, click("#btn-doc-font-effects")]],
  ["글꼴 기본값 설정", "doc-font-default-dialog", [selectDocText, FONT_DIALOG, click("#btn-doc-font-default")]],
  ["도형 삽입", "doc-shape-dialog", [DOC_MENU("insert-shape")]],
  ["도형 편집", "doc-shape-dialog", [
    DOC_MENU("insert-shape"),
    wait("#doc-shape-dialog[open]"),
    click("#btn-doc-shape-ok"),
    wait("#doc-shape-dialog[open]", { state: "hidden" }),
    (page) => page.waitForSelector("#doc-editor figure.eo-doc-shape"),
    (page) => page.evaluate(() => document.querySelector("#doc-editor figure.eo-doc-shape").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }))),
    wait("#doc-shape-dialog[open]"),
    shown("doc-shape-dialog", "#btn-doc-shape-delete"),
  ]],
  ["문서 개요", "outline-dialog", [DOC_MENU("view-outline"), wait("#outline-dialog[open]"), shown("outline-dialog", "#doc-nav-search-row"), shown("outline-dialog", "#doc-nav-tabs")]],
  ["문서 개요 검색 옵션", "outline-dialog", [
    DOC_MENU("view-outline"),
    wait("#outline-dialog[open]"),
    click("#doc-nav-search-btn"),
    wait("#doc-nav-search-options-menu:not([hidden])"),
    (page) => page.evaluate(() => {
      const item = [...document.querySelectorAll("#doc-nav-search-options-menu .md-item")].find((el) => el.textContent.trim() === "옵션(O)…");
      if (!item) throw new Error("missing search options item");
      item.click();
    }),
    shown("outline-dialog", "#doc-nav-search-opts-panel"),
  ]],
  ["문서 개요 페이지 탭", "outline-dialog", [DOC_MENU("view-outline"), wait("#outline-dialog[open]"), click("#doc-nav-tab-pages"), selected("outline-dialog", "#doc-nav-tab-pages"), shown("outline-dialog", "#doc-nav-pane-pages")]],
  ["문서 개요 검색 결과 탭", "outline-dialog", [
    DOC_MENU("view-outline"),
    wait("#outline-dialog[open]"),
    (page) => page.fill("#doc-nav-search-input", "가"),
    selected("outline-dialog", "#doc-nav-tab-results"),
    shown("outline-dialog", "#doc-nav-pane-results"),
  ]],
  ["문서 개요 검색 결과 목록", "outline-dialog", [
    async (page) => {
      await page.click("#doc-editor");
      await page.keyboard.type("가나다라마바사");
    },
    DOC_MENU("view-outline"),
    wait("#outline-dialog[open]"),
    (page) => page.fill("#doc-nav-search-input", "가"),
    selected("outline-dialog", "#doc-nav-tab-results"),
    shown("outline-dialog", "#doc-nav-pane-results"),
    shown("outline-dialog", "#doc-nav-search-list .outline-item"),
  ]],
  ["문서 검사", "doc-inspect-dialog", [click('[data-verify-act="doc-inspect"]')]],
  ["문서 검사 개인 정보", "doc-inspect-dialog", [
    DOC_MENU("layout-watermark"),
    wait("#doc-watermark-dialog[open]"),
    (page) => page.evaluate(() => {
      const text = document.getElementById("doc-wm-text");
      text.value = "대외비";
      text.dispatchEvent(new Event("input", { bubbles: true }));
    }),
    click("#btn-doc-wm-ok"),
    wait("#doc-watermark-dialog[open]", { state: "hidden" }),
    click('[data-verify-act="doc-inspect"]'),
    wait("#doc-inspect-dialog[open]"),
    shown("doc-inspect-dialog", "#doc-inspect-privacy-section"),
  ]],
  ["접근성 검사", "a11y-check-dialog", [click('[data-verify-act="a11y-check"]')]],
  ["접근성 검사 빠른 수정", "a11y-check-dialog", [
    click('[data-studio-menu-cmd="insert-form-control"]'),
    wait("#doc-form-dialog[open]"),
    click("#btn-doc-form-ok"),
    wait("#doc-form-dialog[open]", { state: "hidden" }),
    click('[data-verify-act="a11y-check"]'),
    wait("#a11y-check-dialog[open]"),
    shown("a11y-check-dialog", "#a11y-check-list .a11y-check-row"),
    click("#a11y-check-list .a11y-check-row"),
    shown("a11y-check-dialog", "#btn-a11y-check-fix"),
  ]],
  ["문서 암호화", "office-password-dialog", [DOC_MENU("doc-encrypt")]],
  ["문서 암호화 기존 암호", "office-password-dialog", [
    DOC_MENU("doc-encrypt"),
    wait("#office-password-dialog[open]"),
    (page) => page.fill("#office-pwd-input", "secret-1234"),
    (page) => page.fill("#office-pwd-confirm", "secret-1234"),
    click("#btn-office-pwd-ok"),
    wait("#office-password-dialog[open]", { state: "hidden" }),
    DOC_MENU("doc-encrypt"),
    wait("#office-password-dialog[open]"),
    shown("office-password-dialog", "#btn-office-pwd-clear"),
  ]],
  ["편집 제한 보호 중", "doc-restrict-dialog", [
    DOC_MENU("doc-restrict-editing"),
    wait("#doc-restrict-dialog[open]"),
    click("#doc-restrict-enable"),
    click("#btn-doc-restrict-start"),
    wait("#doc-restrict-dialog[open]", { state: "hidden" }),
    DOC_MENU("doc-restrict-editing"),
    wait("#doc-restrict-dialog[open]"),
    shown("doc-restrict-dialog", "#doc-restrict-active-section"),
    shown("doc-restrict-dialog", "#btn-doc-restrict-stop"),
  ]],
  ["문서 암호 열기", "office-open-password-dialog", [(page) => page.evaluate(() => { void window.__CONSORSOFFICE_OFFICE_PASSWORD__.promptOpenPassword(document); })]],
  ["다른 형식으로 내보내기", "export-dialog", [click('[data-export-dialog="true"]')]],
  ["함수 마법사", "doc-fn-dialog", [pasteTable, DOC_MENU("data-fn-browser")]],
  ["명령 팔레트", "cmd-palette-modal", [press("#btn-command-palette")]],
  ["문장 진단 및 요약", "smart-dialog", [DOC_MENU("smart-diagnose")]],
  ["문서 엔진 성능 진단", "bench-dialog", [paletteCommand("성능 진단", "문서 엔진 성능 진단")]],
  ["코파일럿 모델 설정", "copilot-model-dialog", [press("#btn-copilot-toggle"), press("#btn-copilot-more"), press("#btn-copilot-settings")]],
  ["코파일럿 모델 설정 관리자 정책", "copilot-model-dialog", [
    shellMock("enterprise"),
    press("#btn-copilot-toggle"),
    press("#btn-copilot-more"),
    press("#btn-copilot-settings"),
    wait("#copilot-model-dialog[open]"),
    shown("copilot-model-dialog", "#copilot-enterprise-row"),
  ]],
  ["코파일럿 MCP 연동", "copilot-mcp-dialog", [press("#btn-copilot-toggle"), press("#btn-copilot-more"), press("#btn-copilot-mcp")]],
  ["코파일럿 MCP 연동 외부 도구 승인", "copilot-mcp-dialog", [
    shellMock("mcp"),
    press("#btn-copilot-toggle"),
    press("#btn-copilot-more"),
    press("#btn-copilot-mcp"),
    wait("#copilot-mcp-dialog[open]"),
    shown("copilot-mcp-dialog", "#copilot-mcp-approvals-row"),
  ]],
];

/** Violations the step may still have (`KNOWN_DIALOG_VIOLATIONS`), minus what the browser's fonts decide: a clipped box is listed but its absence is not an error. */
export function judge(stepName, found, known = KNOWN_DIALOG_VIOLATIONS[stepName] ?? []) {
  const keys = found.map((v) => v.key);
  const added = found.filter((v) => !known.includes(v.key));
  const stale = known.filter((key) => !keys.includes(key) && !key.includes(" clip "));
  const lines = [
    ...added.map((v) => `  ${v.message}`),
    ...stale.map((key) => `  fixed, remove from dialog-known.mjs: ${key}`),
  ];
  if (lines.length) throw new Error(`${stepName}: ${added.length} new, ${stale.length} fixed\n${lines.join("\n")}`);
}

function layoutStep([name, dialogId, opens]) {
  return [`dialog layout: ${name}`, async (page) => {
    for (const open of opens) await open(page);
    await page.waitForSelector(`#${dialogId}[open]`);
    judge(name, analyzeDialog(await measureDialog(page, dialogId)));
  }];
}

/** The footer-order rules alone, for the find/replace footer of formats whose other dialog rules are outside this step. */
function footerOrderStep([name, dialogId, opens]) {
  return [`dialog footer order: ${name}`, async (page) => {
    for (const open of opens) await open(page);
    await page.waitForSelector(`#${dialogId}[open]`);
    const found = analyzeFooterOrder(await page.evaluate(collectDialog, [dialogId, ROW_SELECTOR, CONTROL_SELECTOR, NON_BOX_TAGS]));
    if (found.length) throw new Error(`${name}: ${found.map((v) => v.message).join("; ")}`);
  }];
}

/** A slide dialog through the opener the double click and the ribbon use (`slide-dialogs.js`), with the element it edits. */
const slideDialog = (opener, element) => (page) => page.evaluate(([name, spec]) => {
  const canvas = window.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.dialogs[name](spec ? canvas.addElement(spec) : null);
}, [opener, element]);
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A slide menu act (`slide-format.js`, `slide-page.js`, `slide-anim.js`), after an optional text box was added and selected. */
const slideAct = (act, { withElement = false, before = [] } = {}) => (page) => page.evaluate(([name, add, first]) => {
  if (add) window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 100, y: 100, w: 300, h: 80, text: "글상자" });
  for (const prior of first) window.__CONSORSOFFICE_SLIDE_RUN_ACT__(prior);
  window.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
}, [act, withElement, before]);

export const SLIDE_DIALOGS = [
  ["도형 서식", "slide-fmt-dialog", [slideAct("format-shape", { withElement: true })]],
  ["도형 서식 효과", "slide-fmt-dialog", [slideAct("format-shape", { withElement: true }), click('#slide-fmt-dialog [data-fmt-tab="effects"]')]],
  ["도형 서식 크기 및 속성", "slide-fmt-dialog", [slideAct("format-shape", { withElement: true }), click('#slide-fmt-dialog [data-fmt-tab="size"]')]],
  ["도형 서식 그라데이션", "slide-fmt-dialog", [slideAct("format-shape", { withElement: true }), wait("#slide-fmt-dialog[open]"), chooseShown("slide-fmt-dialog", "#slide-fmt-fill-mode", "gradient", "#slide-fmt-grad-row")]],
  ["도형 서식 그림", "slide-fmt-dialog", [slideAct("format-shape", { withElement: true }), wait("#slide-fmt-dialog[open]"), chooseShown("slide-fmt-dialog", "#slide-fmt-fill-mode", "picture", "#slide-fmt-pic-row")]],
  ["단락", "slide-para-dialog", [slideAct("format-para", { withElement: true })]],
  ["배경 서식", "slide-bg-dialog", [slideAct("format-background")]],
  ["배경 서식 단색", "slide-bg-dialog", [slideAct("format-background"), wait("#slide-bg-dialog[open]"), chooseShown("slide-bg-dialog", "#slide-bg-mode", "solid", "#slide-bg-solid-row")]],
  ["배경 서식 그라데이션", "slide-bg-dialog", [slideAct("format-background"), wait("#slide-bg-dialog[open]"), chooseShown("slide-bg-dialog", "#slide-bg-mode", "gradient", "#slide-bg-gradient-row")]],
  ["배경 서식 그림", "slide-bg-dialog", [slideAct("format-background"), wait("#slide-bg-dialog[open]"), chooseShown("slide-bg-dialog", "#slide-bg-mode", "picture", "#slide-bg-picture-row")]],
  ["머리글 및 바닥글", "slide-footer-dialog", [slideAct("header-footer")]],
  ["머리글 및 바닥글 메모 및 유인물", "slide-footer-dialog", [slideAct("header-footer"), click('[data-sf-tab="handout"]')]],
  ["애니메이션 창", "slide-anim-dialog", [slideAct("anim-pane", { withElement: true, before: ["anim:entrance:fade"] })]],
  ["슬라이드 쇼 설정", "slide-show-dialog", [slideAct("show-setup")]],
  // The question after a rehearsal opens only at the end of a show, so the step fills and opens it as the end does (`slide-rehearse.js`).
  ["예행 연습", "slide-rehearse-dialog", [(page) => page.evaluate(() => {
    document.getElementById("slide-rehearse-message").textContent = "슬라이드 쇼 총 시간은 0:01:23입니다. 새 슬라이드 시간을 저장하시겠습니까?";
    window.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document).openDialog("slide-rehearse-dialog");
  })]],
  ["텍스트 효과", "slide-wa-dialog", [slideAct("text-effects", { withElement: true })]],
  ["WordArt", "slide-wa-gallery", [slideAct("insert-wordart")]],
  ["화면 전환", "slide-trans-dialog", [slideAct("transition-dialog")]],
  ["화면 전환 축", "slide-trans-dialog", [slideAct("transition-dialog"), wait("#slide-trans-dialog[open]"), chooseShown("slide-trans-dialog", "#slide-trans-effect", "split", '.custom-select[data-select-id="slide-trans-axis"]')]],
  ["문자 간격", "slide-spacing-dialog", [slideAct("char-spacing-dialog", { withElement: true })]],
  ["선택 창", "slide-select-dialog", [slideAct("select-pane", { withElement: true })]],
  ["열", "slide-cols-dialog", [slideAct("text-cols:more", { withElement: true })]],
  ["사용자 지정 쇼", "slide-shows-dialog", [slideAct("custom-shows")]],
  ["사용자 지정 쇼 편집", "slide-shows-dialog", [slideAct("custom-shows"), wait("#slide-shows-dialog[open]"), click("#btn-slide-shows-new"), shown("slide-shows-dialog", "#slide-shows-edit-pane"), shown("slide-shows-dialog", "#btn-slide-shows-ok")]],
  ["실행 설정", "slide-action-dialog", [slideAct("action-dialog", { withElement: true })]],
  ["실행 설정 슬라이드 번호", "slide-action-dialog", [slideAct("action-dialog", { withElement: true }), wait("#slide-action-dialog[open]"), chooseShown("slide-action-dialog", "#sa-link-click", "slide", "#sa-slide-click")]],
  ["실행 설정 마우스를 위에 놓았을 때 탭", "slide-action-dialog", [slideAct("action-dialog", { withElement: true }), tab("slide-action-dialog", "#slide-action-tab-hover")]],
  ["메모", "slide-comments-dialog", [slideAct("comments-show")]],
  ["색 구성표", "slide-colors-dialog", [slideAct("color-scheme")]],
  ["빠른 스타일", "slide-quick-styles-dialog", [slideAct("quick-styles", { withElement: true })]],
  ["테마", "slide-theme-dialog", [slideAct("theme-gallery"), click("#eo-theme-popup .eo-theme-popup-options")]],
  ["비교", "slide-compare-dialog", [slideAct("slide-compare")]],
  ["슬라이드 크기", "slide-size-dialog", [slideAct("slide-size")]],
  ["슬라이드 글꼴", "doc-font-dialog", [slideAct("font-dialog", { withElement: true })]],
  ["마스터 레이아웃", "slide-layout-dialog", [click('[data-studio-menu-cmd="slide-mod-master"]')]],
  ["도형", "slide-shape-dialog", [slideDialog("openShapeDialog")]],
  ["도형 편집", "slide-shape-dialog", [slideDialog("openShapeDialog", { kind: "shape", x: 100, y: 100, w: 220, h: 100, text: "도형", shapeType: "roundRect" }), shown("slide-shape-dialog", "#btn-slide-shape-delete")]],
  ["표", "slide-table-dialog", [slideDialog("openTableDialog")]],
  ["표 편집", "slide-table-dialog", [slideDialog("openTableDialog", { kind: "table", x: 100, y: 100, w: 240, h: 120 }), shown("slide-table-dialog", "#btn-slide-table-delete")]],
  ["차트", "slide-chart-dialog", [slideDialog("openChartDialog")]],
  ["차트 편집", "slide-chart-dialog", [slideDialog("openChartDialog", { kind: "chart", x: 100, y: 100, w: 320, h: 200 }), shown("slide-chart-dialog", "#btn-slide-chart-delete")]],
  ["그림", "slide-image-dialog", [slideDialog("openImageDialog", { kind: "image", x: 100, y: 100, w: 240, h: 160, data: PNG_1X1, mime: "image/png" })]],
  ["소리 녹음", "slide-audio-record-dialog", [slideAct("record-audio")]],
  ["미디어 재생 옵션", "slide-media-opts-dialog", [(page) => page.evaluate((png) => {
    const wav = new Uint8Array(44);
    wav.set([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0, 68, 172, 0, 0, 136, 88, 1, 0, 2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0]);
    const mediaId = window.__CONSORSOFFICE_SLIDE_MEDIA__.register(wav, "wav");
    window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "image", x: 100, y: 100, w: 120, h: 120, data: png, mime: "image/png", mediaId });
    window.__CONSORSOFFICE_SLIDE_RUN_ACT__("media-opts");
  }, PNG_1X1)]],
  ["문서 속성", "doc-properties-dialog", [click('[data-studio-menu-cmd="doc-properties"]')]],
  ["슬라이드 옵션 일반", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]')]],
  ["슬라이드 옵션 언어 교정", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="proofing"]')]],
  ["슬라이드 옵션 저장", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="save"]')]],
  ["슬라이드 옵션 접근성", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="accessibility"]')]],
  ["슬라이드 옵션 고급", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="advanced"]')]],
  ["슬라이드 옵션 리본 사용자 지정", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="ribbon"]')]],
  ["슬라이드 옵션 빠른 실행 도구 모음", "slide-options-dialog", [click('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]'), click('[data-slide-opt-tab="quick"]')]],
];

export const PDF_DIALOGS = [
  ["형광펜·밑줄 주석", "pdf-highlight-dialog", [click('[data-studio-menu-cmd="pdf-mod-highlight"]')]],
  ["페이지 분할·병합", "pdf-splitmerge-dialog", [(page) => page.evaluate(() => document.getElementById("pdf-splitmerge-dialog").showModal())]],
  ["페이지 분할·병합 PDF 나누기 탭", "pdf-splitmerge-dialog", [(page) => page.evaluate(() => {
    // Open through the dialog's own opener so its tabs are bound; the pending choice promise is left to the closed page.
    const edit = window.__CONSORSOFFICE_CREATE_PDF_EDIT__({ document, desktopBridge: window.__CONSORSOFFICE_DESKTOP_BRIDGE__ });
    void edit.splitMerge();
  }), tab("pdf-splitmerge-dialog", "#pdf-sm-tab-split")]],
  ["페이지 분할·병합 PDF 나누기 오류", "pdf-splitmerge-dialog", [
    (page) => page.evaluate(() => {
      const edit = window.__CONSORSOFFICE_CREATE_PDF_EDIT__({ document, desktopBridge: window.__CONSORSOFFICE_DESKTOP_BRIDGE__ });
      void edit.splitMerge();
    }),
    tab("pdf-splitmerge-dialog", "#pdf-sm-tab-split"),
    (page) => page.evaluate(() => { document.getElementById("pdf-splitmerge-range").value = ""; }),
    click("#btn-pdf-splitmerge-run"),
    shown("pdf-splitmerge-dialog", "#pdf-splitmerge-error"),
  ]],
  ["문서 구조", "outline-dialog", [click('[data-studio-menu-cmd="view-outline"]')]],
  ["개인정보 지우기", "pii-dialog", [click('[data-studio-menu-cmd="scrub-pii"]')]],
  ["문서 보안 검사", "security-dialog", [click('[data-studio-menu-cmd="review-verify"]')]],
  ["제품 정보", "about-dialog", [click('[data-about-open="true"]')]],
  ["도움말", "help-dialog", [click('[data-help-open="true"]')]],
];

export const BASE_DIALOGS = [
  ["필드 추가", "base-field-dialog", [press("#btn-base-add-field")]],
  ["필드 추가 선택 옵션", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "select", "#base-field-row-options")]],
  ["필드 추가 숫자 범위", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "number", "#base-field-row-num-bounds")]],
  ["필드 추가 관계 테이블", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "relation", "#base-field-row-relation")]],
  ["필드 추가 수식", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "formula", "#base-field-row-formula")]],
  ["필드 설정", "base-field-dialog", [press(".base-field-edit-btn")]],
  ["표 데이터 가져오기", "base-import-dialog", [press("#btn-base-import")]],
  ["표 데이터 가져오기 다중 시트", "base-import-dialog", [
    press("#btn-base-import"),
    wait("#base-import-dialog[open]"),
    (page) => page.setInputFiles("#base-import-file", {
      name: "recipients.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: MULTI_SHEET_XLSX(),
    }),
    shown("base-import-dialog", "#base-import-sheet-row"),
    shown("base-import-dialog", "#base-import-name-row"),
  ]],
  ["필드 추가 텍스트", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "text", "#base-field-row-maxlen")]],
  ["필드 추가 다중 선택", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "multiSelect", "#base-field-row-options")]],
  ["필드 추가 날짜", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "date", "#base-field-row-validation")]],
  ["필드 추가 확인란", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "checkbox", "#base-field-row-validation")]],
  ["필드 추가 웹 주소", "base-field-dialog", [press("#btn-base-add-field"), wait("#base-field-dialog[open]"), chooseShown("base-field-dialog", "#base-field-type", "url", "#base-field-row-maxlen")]],
];

export const BOARD_DIALOGS = [
  ["요소 분석", "board-analysis-dialog", [press("#btn-board-analyze")]],
  ["차트 데이터 편집", "board-chart-dialog", [press("#btn-board-add-chart"), wait(".board-node--chart"), (page) => page.evaluate(() => {
    document.querySelector(".board-node--chart").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  })]],
];

export const sheetDialogSteps = [
  ...SHEET_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
  footerOrderStep(["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]]),
  // PD-1083: the places tree and recent email list scroll long addresses horizontally with no row ellipsis or clipping.
  ["하이퍼링크 주소 목록: 긴 주소는 말줄임 없이 가로로 스크롤된다", async (page) => {
    await page.waitForSelector('#pane-sheet td[data-cell]');
    const long = {
      pages: "https://example.com/guide/very-long-path/with/segments?query=hyperlinks&lang=ko",
      files: "file:///Users/me/Documents/very-long-folder-name/very-long-workbook-name.xlsx",
      emails: "mailto:team@example.com?subject=very-long-subject-line-for-the-horizontal-scroll-guard",
    };
    await page.evaluate((seed) => {
      localStorage.setItem("consorsoffice.sheet.recentLinkPages", JSON.stringify([seed.pages]));
      localStorage.setItem("consorsoffice.sheet.recentLinkFiles", JSON.stringify([seed.files]));
      localStorage.setItem("consorsoffice.sheet.recentLinkEmails", JSON.stringify([seed.emails]));
    }, long);
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="insert-link"]').click());
    await page.waitForSelector("#sheet-link-dialog[open]");
    const measure = (listId) => page.evaluate((id) => {
      const ul = document.getElementById(id);
      const li = ul.querySelector("li");
      const cs = getComputedStyle(li);
      ul.scrollLeft = ul.scrollWidth;
      const reached = ul.scrollLeft;
      ul.scrollLeft = 0;
      return { text: li.textContent, style: [cs.whiteSpace, cs.overflowX, cs.textOverflow], list: [ul.clientWidth, ul.scrollWidth], reached };
    }, listId);
    await page.evaluate(() => document.getElementById("sheet-link-place-pages").click());
    const pages = await measure("sheet-link-web-entries");
    assert.equal(pages.text, long.pages, "the row keeps the whole URL");
    assert.deepEqual(pages.style, ["nowrap", "visible", "clip"], "the row is one line with no hidden overflow or ellipsis");
    assert.ok(pages.list[1] > pages.list[0] + 50 && pages.reached > 50, "the places list scrolls horizontally to reveal the whole URL");
    await page.evaluate(() => document.getElementById("sheet-link-place-files").click());
    const files = await measure("sheet-link-web-entries");
    assert.equal(files.text, long.files, "the row keeps the whole file path");
    assert.deepEqual(files.style, ["nowrap", "visible", "clip"]);
    assert.ok(files.list[1] > files.list[0] + 50 && files.reached > 50, "the places list scrolls long file paths horizontally");
    await page.evaluate(() => document.getElementById("sheet-link-tab-email").click());
    const email = await measure("sheet-link-email-recent");
    assert.equal(email.text, long.emails, "the row keeps the whole mailto target");
    assert.deepEqual(email.style, ["nowrap", "visible", "clip"]);
    assert.ok(email.list[1] > email.list[0] + 50 && email.reached > 50, "the recent email list scrolls horizontally");
  }],
  // PD-1085: the four target icons render at 20x20 inside the vertical menu and recent lists hold 25/50 entries with vertical+horizontal scroll.
  ["하이퍼링크 연결 대상 아이콘 4종과 최근 주소 25/50 상한이 렌더되고 스크롤된다", async (page) => {
    await page.waitForSelector('#pane-sheet td[data-cell]');
    await page.evaluate(() => {
      const pages = Array.from({ length: 30 }, (_, i) => `https://example.org/long-segment-path/page-${String(i + 1).padStart(2, "0")}?q=hyperlink-scroll`);
      const files = Array.from({ length: 60 }, (_, i) => `file:///Users/me/Documents/reports/workbook-${String(i + 1).padStart(2, "0")}.xlsx`);
      const emails = Array.from({ length: 30 }, (_, i) => `mailto:member${String(i + 1).padStart(2, "0")}@example.com?subject=weekly-report-review`);
      localStorage.setItem("consorsoffice.sheet.recentLinkPages", JSON.stringify(pages));
      localStorage.setItem("consorsoffice.sheet.recentLinkFiles", JSON.stringify(files));
      localStorage.setItem("consorsoffice.sheet.recentLinkEmails", JSON.stringify(emails));
    });
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="insert-link"]').click());
    await page.waitForSelector("#sheet-link-dialog[open]");
    const icons = await page.evaluate(() => ["web", "doc", "new", "email"].map((k) => {
      const box = document.querySelector(`#sheet-link-tab-${k} .sheet-link-target-icon`);
      const svg = box?.querySelector("svg.eo-icon");
      const r = box?.getBoundingClientRect();
      return { k, hasSvg: Boolean(svg), paths: svg?.querySelectorAll("path").length ?? 0, w: Math.round(r?.width ?? 0), h: Math.round(r?.height ?? 0) };
    }));
    for (const ic of icons) {
      assert.equal(ic.hasSvg, true, `${ic.k} target icon rendered`);
      assert.ok(ic.paths >= 6, `${ic.k} icon has multi-layer paths`);
      assert.deepEqual([ic.w, ic.h], [20, 20], `${ic.k} icon is 20x20`);
    }
    await page.evaluate(() => document.getElementById("sheet-link-place-files").click());
    const fileStats = await page.evaluate(() => {
      const ul = document.getElementById("sheet-link-web-entries");
      return { count: ul.children.length, scrollH: ul.scrollHeight, clientH: ul.clientHeight, scrollW: ul.scrollWidth, clientW: ul.clientWidth };
    });
    assert.equal(fileStats.count, 50, "recent files caps at 50");
    assert.ok(fileStats.scrollH > fileStats.clientH + 200 && fileStats.scrollW > fileStats.clientW + 50, "recent files scrolls both axes");
    await page.evaluate(() => document.getElementById("sheet-link-place-pages").click());
    assert.equal(await page.evaluate(() => document.getElementById("sheet-link-web-entries").children.length), 25, "browsed pages caps at 25");
    await page.evaluate(() => document.getElementById("sheet-link-tab-email").click());
    const emailStats = await page.evaluate(() => {
      const ul = document.getElementById("sheet-link-email-recent");
      return { count: ul.children.length, scrollH: ul.scrollHeight, clientH: ul.clientHeight, scrollW: ul.scrollWidth, clientW: ul.clientWidth };
    });
    assert.equal(emailStats.count, 25, "recent emails caps at 25");
    assert.ok(emailStats.scrollH > emailStats.clientH + 100 && emailStats.scrollW > emailStats.clientW + 50, "recent emails scrolls both axes");
  }],
  ["대화상자 키: 셀 서식 입력칸 Enter가 확인을 실행한다", async (page) => {
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await page.click('#pane-sheet td[data-cell="B2"]');
    await page.evaluate(() => document.querySelector('[data-sheet-numfmt="dialog"]').click());
    await page.waitForSelector("#sheet-numfmt-dialog[open]");
    await page.focus("#sheet-numfmt-code");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("sheet-numfmt-dialog").open);
  }],
];
export const docDialogSteps = [
  ...DOC_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
  footerOrderStep(["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]]),
  ["대화상자 키: 페이지 설정 입력칸 Enter가 확인을 실행한다", async (page) => {
    await page.waitForSelector("#doc-editor");
    await page.waitForFunction(() => Boolean(window.__CONSORSOFFICE_DOC_RUNS_UI__));
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="layout-paper"]').click());
    await page.waitForSelector("#doc-page-setup-dialog[open]");
    await page.focus("#doc-ps-top");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("doc-page-setup-dialog").open);
    assert.equal(await page.evaluate(() => document.activeElement?.id === "doc-editor"), true, "페이지 설정 확인 뒤 포커스가 편집기로 돌아온다");
  }],
];
export const slideDialogSteps = [
  ...SLIDE_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
  footerOrderStep(["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]]),
];
export const pdfDialogSteps = [
  ...PDF_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
];
export const baseDialogSteps = [
  ...BASE_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
  footerOrderStep(["찾기 및 바꾸기", "find-dialog", [click('[data-studio-menu-cmd="replace"]')]]),
];
export const boardDialogSteps = [
  ...BOARD_DIALOGS.map(layoutStep),
  footerOrderStep(["찾기", "find-dialog", [click('[data-studio-menu-cmd="find"]')]]),
];
