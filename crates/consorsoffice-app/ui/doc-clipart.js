(function (host) {
  "use strict";

  // DOC 삽입 탭의 클립아트 갤러리. 외부 에셋 없이 클린룸 벡터 24종을 SVG path로만 그린다.
  // 색은 그림 자체의 고정 팔레트(참조 화면에서 읽은 강조색 계열)이고 새 CSS 색 토큰은 만들지 않는다.
  const THEME = {
    blue: "#357bff",
    blueLight: "#5490ff",
    navy: "#2b4c7e",
    green: "#3f9a48",
    greenLight: "#4aa653",
    red: "#e5483f",
    orange: "#e87a1f",
    yellow: "#f6e04c",
    dark: "#1f2937",
    light: "#f5f7fb",
    white: "#ffffff",
  };
  const C = (name) => THEME[name] || name;

  // parts: "p:path|fill|stroke|width", "c:cx,cy,r|fill|stroke|width", "r:x,y,w,h,rx|fill|stroke|width"
  const CLIPART = Object.freeze([
    ["star", "별", "p:M24 4L29.4 17.7L44 18.8L32.7 28.4L36.2 42.7L24 35L11.8 42.7L15.3 28.4L4 18.8L18.6 17.7Z|yellow|orange|1.6"],
    ["heart", "하트", "p:M24 41C10 31 5 23.5 5 16.5C5 10.4 9.8 6 15.3 6C19 6 21.9 8 24 11C26.1 8 29 6 32.7 6C38.2 6 43 10.4 43 16.5C43 23.5 38 31 24 41Z|red|red|1.5"],
    ["arrow", "오른쪽 화살표", "p:M5 18H28V9L43 24L28 39V30H5Z|blue|blue|1.5"],
    ["check", "체크 표시", "p:M8 25L19 36L41 11|none|green|5.5"],
    ["bulb", "전구", "c:24,20,12|yellow|orange|1.5 p:M18 32H30V38H18Z|light|orange|1.4 p:M20 40H28V44H20Z|dark|orange|1.2"],
    ["bubble", "말풍선", "p:M6 7H42V32H23L13 42V32H6Z|light|blue|1.6 p:M13 16H35M13 23H29|none|blue|1.8"],
    ["cloud", "구름", "p:M11 36C4 36 2 30 4 25C6 20 11 19 15 20C17 12 25 8 32 12C36 14 38 18 38 21C44 20 47 25 45 30C44 34 40 36 36 36Z|light|blueLight|1.6"],
    ["sun", "해", "c:24,24,11|yellow|orange|1.6 p:M24 3V9M24 39V45M3 24H9M39 24H45M9 9L13 13M35 35L39 39M39 9L35 13M13 35L9 39|none|orange|2.2"],
    ["moon", "달", "p:M31 5C19 8 12 19 16 30C20 41 33 45 43 38C33 38 26 31 26 22C26 15 28 9 31 5Z|yellow|navy|1.5"],
    ["flower", "꽃", "c:24,16,7|red|red|1.4 c:34,23,7|orange|orange|1.4 c:31,34,7|yellow|orange|1.4 c:17,34,7|yellow|orange|1.4 c:14,23,7|red|red|1.4 c:24,24,5|yellow|dark|1.3 p:M24 30V44M24 38L31 35|none|green|2"],
    ["tree", "나무", "p:M24 4L10 22H17L7 36H20V44H28V36H41L31 22H38Z|greenLight|green|1.5 p:M24 30V42|none|dark|1.5"],
    ["house", "집", "p:M5 23L24 6L43 23H37V42H11V23Z|light|blue|1.6 p:M18 28H30V42H18Z|orange|orange|1.4 p:M14 32H19V36H14Z|blueLight|blue|1.1"],
    ["gift", "선물", "p:M8 19H40V43H8Z|orange|red|1.5 p:M21 19H27V43H21Z|yellow|orange|1.3 p:M5 15H43V22H5Z|red|red|1.4 p:M24 15C16 7 11 13 17 17C20 19 24 17 24 15ZM24 15C32 7 37 13 31 17C28 19 24 17 24 15Z|none|yellow|1.8"],
    ["trophy", "트로피", "p:M14 6H34V18C34 25 29 29 24 29C19 29 14 25 14 18Z|yellow|orange|1.6 p:M14 10H7V17C7 22 11 24 16 24M34 10H41V17C41 22 37 24 32 24|none|orange|2 p:M20 29H28V37H20Z|orange|orange|1.3 p:M14 37H34V44H14Z|navy|blue|1.4"],
    ["note", "음표", "p:M18 36V10L36 7V31|none|blue|3.2 c:14,36,4|blue|blue|1.3 c:32,31,4|blue|blue|1.3 p:M18 17L36 14|none|blueLight|2.4"],
    ["book", "책", "p:M7 8C10 5 16 5 22 8V42C16 39 10 39 7 42Z|blueLight|navy|1.5 p:M41 8C38 5 32 5 26 8V42C32 39 38 39 41 42Z|light|blue|1.5 p:M12 14C14 13 17 13 19 14M12 20C14 19 17 19 19 20M29 14C31 13 34 13 36 14M29 20C31 19 34 19 36 20|none|dark|1.1"],
    ["pencil", "연필", "p:M11 36L14 26L34 6L42 14L22 34Z|yellow|orange|1.5 p:M34 6L42 14L46 10L38 2Z|red|red|1.3 p:M11 36L17 38L14 26Z|light|dark|1.3 p:M14 42L8 36L4 44Z|orange|dark|1.3"],
    ["clock", "시계", "c:24,24,18|light|blue|1.8 p:M24 12V24L33 30|none|dark|2.4 c:24,24,1.6|blue|blue|1"],
    ["flag", "깃발", "p:M10 4V44|none|dark|2.4 p:M12 7C21 3 29 11 38 7V28C29 32 21 24 12 28Z|red|red|1.5 c:10,4,2|yellow|orange|1"],
    ["smile", "웃는 얼굴", "c:24,24,18|yellow|orange|1.8 c:18,19,1.7|dark|dark|1 c:30,19,1.7|dark|dark|1 p:M15 28C19 36 29 36 33 28|none|dark|2.2"],
    ["leaf", "나뭇잎", "p:M9 39C8 19 20 7 41 7C41 29 28 40 9 39Z|greenLight|green|1.6 p:M9 39L33 15M17 31L16 21M24 24L34 24|none|green|1.6"],
    ["snow", "눈송이", "p:M24 4V44M7 14L41 34M41 14L7 34M24 12L18 7M24 12L30 7M24 36L18 41M24 36L30 41M15 18L8 17M15 18L13 11M33 30L40 31M33 30L35 37M33 18L40 17M33 18L35 11M15 30L8 31M15 30L13 37|none|blueLight|2.2"],
    ["crown", "왕관", "p:M6 36L4 14L15 23L24 6L33 23L44 14L42 36Z|yellow|orange|1.6 p:M8 39H40V44H8Z|orange|orange|1.3 c:24,28,2|red|red|1 c:15,29,1.5|blue|blue|1 c:33,29,1.5|blue|blue|1"],
    ["question", "물음표", "p:M16 14C16 6 32 4 34 15C35 24 24 24 24 32|none|blue|3.4 c:24,39,2.2|orange|orange|1.2"],
  ]);

  const BY_ID = new Map(CLIPART.map(([id, label]) => [id, { id, label }]));

  function circleD(cx, cy, r) {
    return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
  }

  function roundRectD(x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    return `M${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${y + h - rr}Q${x + w} ${y + h} ${x + w - rr} ${y + h}H${x + rr}Q${x} ${y + h} ${x} ${y + h - rr}V${y + rr}Q${x} ${y} ${x + rr} ${y}Z`;
  }

  function parsePart(raw) {
    const [head, fill = "none", stroke = "none", width = "1.5"] = raw.split("|");
    const sep = head.indexOf(":");
    const kind = head.slice(0, sep);
    const data = head.slice(sep + 1);
    if (kind === "p") return { d: data, fill: C(fill), stroke: C(stroke), width: Number(width) || 1.5 };
    if (kind === "c") {
      const [cx, cy, r] = data.split(",").map(Number);
      return { d: circleD(cx, cy, r), fill: C(fill), stroke: C(stroke), width: Number(width) || 1.5 };
    }
    const [x, y, w, h, r] = data.split(",").map(Number);
    return { d: roundRectD(x, y, w, h, r || 0), fill: C(fill), stroke: C(stroke), width: Number(width) || 1.5 };
  }

  function createSvg(document, id) {
    const entry = CLIPART.find(([cid]) => cid === id) || CLIPART[0];
    const ns = "http://www.w3.org/2000/svg";
    const make = (tag) => (typeof document.createElementNS === "function" ? document.createElementNS(ns, tag) : document.createElement(tag));
    const svg = make("svg");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("width", "32");
    svg.setAttribute("height", "32");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "eo-clipart-svg");
    svg.dataset.clipartId = entry[0];
    const parts = String(entry[2]).split(/\s+(?=(?:p|c|r):)/);
    for (const raw of parts) {
      const part = parsePart(raw);
      const path = make("path");
      path.setAttribute("d", part.d);
      path.setAttribute("fill", part.fill || "none");
      if (part.stroke && part.stroke !== "none") {
        path.setAttribute("stroke", part.stroke);
        path.setAttribute("stroke-width", String(part.width));
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
      }
      svg.appendChild(path);
    }
    return svg;
  }

  let bound = false;
  let dialogReady = false;

  function ensureDialog(document) {
    let dialog = document.getElementById("doc-clipart-dialog");
    if (!dialog) {
      const wrap = document.createElement("div");
      dialog = document.createElement("dialog");
      dialog.id = "doc-clipart-dialog";
      dialog.className = "tool-dialog";
      dialog.setAttribute("aria-labelledby", "doc-clipart-title");
      wrap.className = "dialog-wrap";
      const title = document.createElement("div");
      title.className = "dialog-title";
      const name = document.createElement("span");
      name.id = "doc-clipart-title";
      name.textContent = "클립아트";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "dialog-close";
      close.setAttribute("data-dialog-close", "");
      close.setAttribute("aria-label", "닫기");
      close.textContent = "×";
      title.appendChild(name);
      title.appendChild(close);
      const body = document.createElement("div");
      body.className = "dialog-body";
      const grid = document.createElement("div");
      grid.id = "doc-clipart-grid";
      grid.className = "slide-wa-grid";
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", "클립아트");
      const status = document.createElement("div");
      status.className = "dialog-status-row";
      const note = document.createElement("span");
      note.id = "doc-clipart-status";
      note.className = "dialog-status";
      note.setAttribute("role", "status");
      note.setAttribute("aria-live", "polite");
      status.appendChild(note);
      body.appendChild(grid);
      body.appendChild(status);
      const footer = document.createElement("div");
      footer.className = "dialog-footer";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "dialog-btn";
      cancel.setAttribute("data-dialog-close", "");
      cancel.textContent = "취소";
      footer.appendChild(cancel);
      wrap.appendChild(title);
      wrap.appendChild(body);
      wrap.appendChild(footer);
      dialog.appendChild(wrap);
      document.body.appendChild(dialog);
    }
    if (!dialogReady) {
      dialogReady = true;
      const grid = dialog.querySelector("#doc-clipart-grid");
      while (grid.firstChild) grid.firstChild.remove();
      for (const [id, label] of CLIPART) {
        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "dialog-btn";
        tile.dataset.clipartId = id;
        tile.setAttribute("aria-label", label);
        tile.title = label;
        tile.appendChild(createSvg(document, id));
        const cap = document.createElement("span");
        cap.className = "eo-clipart-caption";
        cap.textContent = label;
        tile.appendChild(cap);
        tile.addEventListener("click", () => {
          if (typeof host.__CONSORSOFFICE_DOC_CLIPART_INSERT__ === "function") {
            host.__CONSORSOFFICE_DOC_CLIPART_INSERT__(id);
          }
        });
        grid.appendChild(tile);
      }
    }
    return dialog;
  }

  function openGallery() {
    const document = host.document;
    if (!document) return;
    const dialog = ensureDialog(document);
    const sticky = document.getElementById("doc-clipart-status");
    if (sticky) sticky.textContent = "";
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.openDialog) kit.openDialog("doc-clipart-dialog");
    else if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
  }

  function insertClipart(id) {
    const document = host.document;
    const editor = document?.getElementById?.("doc-editor");
    if (!editor) return false;
    const entry = BY_ID.get(id) || CLIPART.find(([cid]) => cid === id);
    if (!entry) return false;
    const clipId = Array.isArray(entry) ? entry[0] : entry.id;
    const label = Array.isArray(entry) ? entry[1] : entry.label;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, editor)) return false;
    const fig = document.createElement("figure");
    fig.className = "eo-doc-shape eo-doc-clipart";
    fig.setAttribute("contenteditable", "false");
    fig.setAttribute("aria-label", label + " 클립아트");
    fig.title = label + " 클립아트";
    Object.assign(fig.dataset, {
      eoShape: "clipart",
      eoClipart: clipId,
      eoShapeW: "48",
      eoShapeH: "48",
      eoShapeFill: "FFFFFF",
      eoShapeStroke: "357BFF",
      eoShapeStrokeW: "1.5",
      eoAlt: label + " 클립아트",
    });
    fig.appendChild(createSvg(document, clipId));
    const block = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.currentRange?.()?.startContainer;
    let anchor = block;
    while (anchor && anchor.parentNode !== editor) anchor = anchor.parentNode;
    const trailing = (node) => {
      const tag = String(node?.tagName || "").toUpperCase();
      const ds = node?.dataset || {};
      return tag === "FOOTER" || node?.id === "hwp-manuscript-preview" || ds.eoHf !== undefined || ds.eoNotes !== undefined || ds.eoComments !== undefined;
    };
    const tail = Array.from(editor.children || []).find(trailing) || null;
    const place = () => {
      if (anchor && anchor.parentNode === editor) editor.insertBefore(fig, anchor.nextSibling);
      else if (tail) editor.insertBefore(fig, tail);
      else editor.appendChild(fig);
      return { changed: true };
    };
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
    if (typeof runs?.withUndo === "function") runs.withUndo(place);
    else place();
    const fb = document.getElementById("status-command-feedback");
    if (fb) fb.textContent = "클립아트 삽입 완료: " + label;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.closeDialog) kit.closeDialog("doc-clipart-dialog");
    else document.getElementById("doc-clipart-dialog")?.close?.();
    try {
      host.__CONSORSOFFICE_DOC_OBJECT_LAYER__?.setPrimarySelection?.(fig);
    } catch {
      // selection is optional for the insert path
    }
    const EventCtor = host.Event;
    if (typeof EventCtor === "function") editor.dispatchEvent(new EventCtor("eo-doc-mutated", { bubbles: true }));
    return true;
  }

  function bindGlobal() {
    if (bound) return;
    bound = true;
    const commandRegistry = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
    commandRegistry?.register?.("doc.clipart-gallery", () => openGallery(), { label: "클립아트" });
    host.__CONSORSOFFICE_DOC_CLIPART_INSERT__ = insertClipart;
    host.__CONSORSOFFICE_DOC_CLIPART__ = Object.freeze({
      CLIPART, openGallery, insertClipart, createSvg,
    });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
