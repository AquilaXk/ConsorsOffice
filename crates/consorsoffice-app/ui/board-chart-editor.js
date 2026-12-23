// BOARD 차트 데이터 편집 창의 표(grid) 편집기. 숨긴 호환 입력(#board-chart-categories·#board-chart-series)을
// 상태 원본으로 두고, 화면 표의 칸을 고칠 때마다 같은 문자열 형식으로 되돌려 적는다.

(function (host) {
  "use strict";

  const parseCategories = (raw) => String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
  const parseSeries = (raw) =>
    String(raw || "").split(/\r?\n/).map((line, idx) => {
      const t = line.trim();
      if (!t) return null;
      const c = t.indexOf(":");
      const name = c >= 0 ? t.slice(0, c).trim() || "계열 " + (idx + 1) : "계열 " + (idx + 1);
      const vals = (c >= 0 ? t.slice(c + 1) : t).split(",").map((v) => Number(v.trim())).filter(Number.isFinite);
      return vals.length > 0 ? { name, values: vals } : null;
    }).filter(Boolean);

  function makeInput(doc, className, ariaLabel, value) {
    const input = doc.createElement("input");
    input.type = "text";
    input.className = "dialog-text-input board-chart-cell " + className;
    input.setAttribute("aria-label", ariaLabel);
    input.value = value;
    return input;
  }

  function readGrid(dlg) {
    const data = dlg.querySelector("#board-chart-data");
    if (!data) return { categories: [], series: [] };
    const heads = [...data.querySelectorAll(".board-chart-data-headcell")];
    const rows = [...data.querySelectorAll(".board-chart-data-row")];
    const kept = rows.map((row) => {
      const cat = String(row.querySelector(".board-chart-data-name")?.value || "").trim();
      const vals = heads.map((_, si) => {
        const raw = String(row.querySelector('.board-chart-data-value[data-series="' + si + '"]')?.value || "").replace(/,/g, "").trim();
        const n = Number(raw);
        return Number.isFinite(n) ? n : 0;
      });
      return { cat, vals };
    }).filter((entry) => entry.cat);
    const categories = kept.map((entry) => entry.cat);
    const series = heads.map((head, si) => ({
      name: String(head.querySelector("input")?.value || "").trim() || "계열 " + (si + 1),
      values: kept.map((entry) => entry.vals[si]),
    }));
    return { categories, series };
  }

  function writeHidden(dlg) {
    const catsIn = dlg.querySelector("#board-chart-categories");
    const serIn = dlg.querySelector("#board-chart-series");
    const { categories, series } = readGrid(dlg);
    if (catsIn) catsIn.value = categories.join(", ");
    if (serIn) serIn.value = series.map((s) => s.name + ": " + s.values.join(", ")).join("\n");
  }

  function render(dlg) {
    const doc = dlg.ownerDocument;
    const data = dlg.querySelector("#board-chart-data");
    if (!data) return;
    const catsIn = dlg.querySelector("#board-chart-categories");
    const serIn = dlg.querySelector("#board-chart-series");
    let categories = parseCategories(catsIn?.value || "");
    let series = parseSeries(serIn?.value || "");
    if (categories.length === 0) categories = [""];
    if (series.length === 0) series = [{ name: "계열 1", values: [] }];

    data.replaceChildren();
    data.style.setProperty("--board-chart-series-count", String(series.length));

    const head = doc.createElement("div");
    head.className = "board-chart-data-head";
    head.setAttribute("role", "row");
    const corner = doc.createElement("div");
    corner.className = "board-chart-data-corner";
    corner.setAttribute("role", "columnheader");
    corner.textContent = "항목";
    head.appendChild(corner);
    series.forEach((ser, si) => {
      const cell = doc.createElement("div");
      cell.className = "board-chart-data-headcell";
      cell.setAttribute("role", "columnheader");
      cell.appendChild(makeInput(doc, "board-chart-data-series", `계열 ${si + 1} 이름`, ser.name));
      head.appendChild(cell);
    });
    data.appendChild(head);

    categories.forEach((cat, ri) => {
      const row = doc.createElement("div");
      row.className = "board-chart-data-row";
      row.setAttribute("role", "row");
      const nameCell = doc.createElement("div");
      nameCell.className = "board-chart-data-namecell";
      nameCell.setAttribute("role", "rowheader");
      nameCell.appendChild(makeInput(doc, "board-chart-data-name", `항목 ${ri + 1}`, cat));
      row.appendChild(nameCell);
      series.forEach((ser, si) => {
        const valueCell = doc.createElement("div");
        valueCell.className = "board-chart-data-valuecell";
        valueCell.setAttribute("role", "gridcell");
        const value = si === 0 && catsIn?.value.trim() === "" && serIn?.value.trim() === "" ? "" : (Number.isFinite(Number(ser.values[ri])) ? String(ser.values[ri]) : "0");
        const input = makeInput(doc, "board-chart-data-value", `계열 ${si + 1} 값 ${ri + 1}`, value);
        input.dataset.series = String(si);
        input.setAttribute("inputmode", "decimal");
        valueCell.appendChild(input);
        row.appendChild(valueCell);
      });
      data.appendChild(row);
    });
  }

  function mount(doc, dlg) {
    const data = dlg.querySelector("#board-chart-data");
    if (!data) return;
    if (data.dataset.bound !== "1") {
      data.dataset.bound = "1";
      data.addEventListener("input", () => writeHidden(dlg));
    }
    const addCat = dlg.querySelector("#btn-board-chart-add-cat");
    if (addCat && addCat.dataset.bound !== "1") {
      addCat.dataset.bound = "1";
      addCat.addEventListener("click", () => {
        const { categories, series } = readGrid(dlg);
        const nextCats = categories.length > 0 ? categories.concat(["항목 " + (categories.length + 1)]) : ["항목 1"];
        const nextSeries = (series.length > 0 ? series : [{ name: "계열 1", values: [] }]).map((s) => ({ name: s.name, values: nextCats.map((_, i) => (i < s.values.length ? s.values[i] : 0)) }));
        if (dlg.querySelector("#board-chart-categories")) dlg.querySelector("#board-chart-categories").value = nextCats.join(", ");
        if (dlg.querySelector("#board-chart-series")) dlg.querySelector("#board-chart-series").value = nextSeries.map((s) => s.name + ": " + s.values.join(", ")).join("\n");
        render(dlg);
      });
    }
    const addSeries = dlg.querySelector("#btn-board-chart-add-series");
    if (addSeries && addSeries.dataset.bound !== "1") {
      addSeries.dataset.bound = "1";
      addSeries.addEventListener("click", () => {
        const { categories, series } = readGrid(dlg);
        const nextCats = categories.length > 0 ? categories : [""];
        const nextSeries = series.concat([{ name: "계열 " + (series.length + 1), values: nextCats.map(() => 0) }]);
        if (dlg.querySelector("#board-chart-categories")) dlg.querySelector("#board-chart-categories").value = nextCats.join(", ");
        if (dlg.querySelector("#board-chart-series")) dlg.querySelector("#board-chart-series").value = nextSeries.map((s) => s.name + ": " + s.values.join(", ")).join("\n");
        render(dlg);
      });
    }
    render(dlg);
  }

  host.__CONSORSOFFICE_BOARD_CHART_EDITOR__ = {
    mount,
    sync: (dlg) => { if (dlg) render(dlg); },
    parseCategories,
    parseSeries,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
