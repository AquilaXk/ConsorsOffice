(function (host) {
  "use strict";

  // The one icon set of the shell (PD-088). Every icon is a 24x24 stroke drawing built from plain
  // path data (no characters, no emoji, no external files) and inserted as an SVG element, so it
  // follows `currentColor` in both themes. Controls declare `data-icon="name"`; their accessible
  // name always comes from `aria-label` or visible text, never from the drawing.

  const SVG_NS = "http://www.w3.org/2000/svg";
  const circle = (cx, cy, r) =>
    "M" + (cx - r) + " " + cy + "a" + r + " " + r + " 0 1 0 " + 2 * r + " 0a" + r + " " + r + " 0 1 0 " + -2 * r + " 0";

  const STROKE_ICONS = Object.freeze({
    save: ["M5 4h11l3 3v13H5z", "M8 4v5h7V4", "M8 20v-6h8v6"],
    "window-list-save": ["M5 4h11l3 3v13H5z", "M8 4v5h7V4", "M8 20v-6h8v6"],
    "window-list-arrange-horizontal": ["M4 5h16v6H4z", "M4 13h16v6H4z"],
    "window-list-arrange-vertical": ["M4 5h7v14H4z", "M13 5h7v14h-7z"],
    undo: ["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-3"],
    redo: ["M15 14l5-5-5-5", "M20 9H10a6 6 0 0 0 0 12h3"],
    // Clean-room redraws of the clipboard, format painter and text direction commands, measured from the
    // reference window's rendered icons (screenshots only); the strokes keep the 24px drawing at full size.
    // The clipboard and brush commands are multi-colour pictograms in COLOR_ICONS below.
    table: ["M4 4.5h16v15H4z", "M9.33 4.5v15", "M14.67 4.5v15", "M4 9.5h16", "M4 14.5h16"],
    link: ["M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7L12 6.3", "M14 10a4 4 0 0 0-5.7 0L5 13.3a4 4 0 0 0 5.7 5.7l1.3-1.3"],
    header: ["M4 4h16v16H4z", "M4 9h16"],
    footnote: ["M5 5h14v10H5z", "M8 19h8", "M9 9h6"],
    search: [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21"],
    "chevron-down": ["M5.5 9L12 15.5L18.5 9"],
    "chevron-up": ["M5.5 15L12 8.5L18.5 15"],
    separator: ["M4 12h16"],
    "chevron-right": ["M9 5.5L15.5 12L9 18.5"],
    "arrow-right": ["M4.5 12H19.5", "M13 6L19.5 12L13 18"],
    "arrow-left": ["M19.5 12H4.5", "M11 6L4.5 12L11 18"],
    // Citation & bibliography 1:1 icons measured from reference captures (PD-1120 real-capture rework).
    "cite-check": ["M5 13L9.5 17.5L19 7"],
    "cite-placeholder": [
      "M9.2 8.2C9.4 6.6 10.6 5.6 12.2 5.6C13.9 5.6 15 6.6 15 8.1C15 9.5 13.8 10.3 12.7 11.3C12.1 11.9 11.9 12.6 11.9 13.8",
      "M11.9 17.8H11.91",
    ],
    "cite-add-source": [
      "M4 5.5H11.5V19H4Z",
      "M11.5 5.5H19V19H11.5Z",
      "M6.5 9.5H9",
      "M6.5 13H9",
      "M14 9.5H16.5",
      "M14 13H16.5",
      "M17.5 3.5V7.5",
      "M15.5 5.5H19.5",
    ],
    "cite-add-placeholder": [
      "M5 4H14L17.5 7.5V19.5H5Z",
      "M14 4V7.5H17.5",
      "M8.5 11C7.6 11.8 7.6 13.2 8.5 14",
      "M10 12.5H12.5",
      "M14 11C14.9 11.8 14.9 13.2 14 14",
      "M19.2 13.8C19.2 12.8 20 12.2 21 12.2C22 12.2 22.6 12.8 22.6 13.7C22.6 14.6 21.8 15.1 21.1 15.8V16.5",
      "M21.1 19H21.11",
    ],
    "bib-insert": [
      "M3.5 5H10.5V18.5H3.5Z",
      "M10.5 5H17.5V12",
      "M12 15.5H20.5",
      "M17.5 12.5L20.5 15.5L17.5 18.5",
    ],
    "bib-update": [
      "M5 4H13.5L17 7.5V19.5H5Z",
      "M13.5 4V7.5H17",
      "M20 7.5V14.5",
      "M20 17.5H20.01",
    ],
    // Concept: format painter (PD-395) and copilot panel (PD-388, PD-475). The brush is a colour pictogram below.
    "thumbs-up": [
      "M3.5 10.5H7.5V20.5H3.5Z",
      "M7.5 10.5L11 3.5C12.5 3.5 13.5 4.8 13.5 6.5V9.5H18.5C19.8 9.5 20.7 10.7 20.4 12L18.9 18.8C18.6 19.8 17.7 20.5 16.6 20.5H7.5",
    ],
    "thumbs-down": [
      "M16.5 3.5H20.5V13.5H16.5Z",
      "M16.5 13.5L13 20.5C11.5 20.5 10.5 19.2 10.5 17.5V14.5H5.5C4.2 14.5 3.3 13.3 3.6 12L5.1 5.2C5.4 4.2 6.3 3.5 7.4 3.5H16.5",
    ],
    "rotate-ccw": ["M4 11a8 8 0 1 1 2.3 5.7", "M4 5v6h6"],
    history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l3 2"],
    pencil: ["M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z", "M15 5l4 4"],
    "arrow-up": ["M12 19.5V4.5", "M6 11L12 4.5L18 11"],
    "arrow-down": ["M12 4.5V19.5", "M6 13L12 19.5L18 13"],
    ellipsis: [circle(5.5, 12, 1.25), circle(12, 12, 1.25), circle(18.5, 12, 1.25)],
    "ellipsis-vertical": [circle(12, 5.5, 1.25), circle(12, 12, 1.25), circle(12, 18.5, 1.25)],
    "chevrons-left": ["M12.5 5.5L6 12L12.5 18.5", "M18 5.5L11.5 12L18 18.5"],
    "chevrons-right": ["M11.5 5.5L18 12L11.5 18.5", "M6 5.5L12.5 12L6 18.5"],
    settings: [
      circle(12, 12, 3),
      circle(12, 12, 6.5),
      "M12 2.5V5.5",
      "M12 18.5V21.5",
      "M2.5 12H5.5",
      "M18.5 12H21.5",
      "M5.3 5.3L7.4 7.4",
      "M16.6 16.6L18.7 18.7",
      "M18.7 5.3L16.6 7.4",
      "M7.4 16.6L5.3 18.7",
    ],
    "message-square": ["M4 4.5H20V16.5H8.5L4 20.5Z"],
    "text-direction": [
      "M3.2 1.8V22.2",
      "M9 1.8V22.2",
      "M14.8 14.4V22.2",
      "M20.6 14.4V22.2",
      "M1.2 19.6L3.2 22.4L5.2 19.6",
      "M7 19.6L9 22.4L11 19.6",
      "M12.8 19.6L14.8 22.4L16.8 19.6",
      "M18.6 19.6L20.6 22.4L22.6 19.6",
      "M11.5 2H22.4",
      "M11.5 2V3.8",
      "M22.4 2V3.8",
      "M16.95 2V12.2",
      "M13.8 12.2H20.1",
    ],
    "circle-alert": [circle(12, 12, 9.5), "M12 7.5V13", "M12 16.5H12.01"],
    "circle-help": [
      circle(12, 12, 9.5),
      "M9.25 9.25C9.25 7.6 10.5 6.5 12 6.5C13.6 6.5 14.75 7.6 14.75 9C14.75 10.5 12.75 11 12 12.5V13.25",
      "M12 16.75H12.01",
    ],
    // Reusable dialog titlebar help, input-clear and RefEdit range-picker glyphs (PD-1086/PD-1088/PD-1089/PD-1090/PD-1091, measured 1:1 from reference captures; adopted PD-1086 paths: dialog-help cosine 0.916/IoU 0.725, sheet-refedit cosine 0.959/IoU 0.852).
    "dialog-help": [
      "M9.2 5.9C9.6 4.7 10.6 4.2 12.1 4.2C13.85 4.2 14.8 5.25 14.8 6.95C14.8 8.45 13.75 9.45 12.65 10.65C11.95 11.4 11.7 12.2 11.7 13.6V14.5",
      "M11.7 18.8H11.71",
    ],
    "input-clear": ["M6.5 6.5L17.5 17.5", "M17.5 6.5L6.5 17.5"],
    "sheet-refedit": ["M12 3L5.5 9.5", "M12 3L18.5 9.5", "M12 3V17", "M5.5 20H18.5"],
    "sheet-refedit-expand": ["M5.5 4H18.5", "M12 21L5.5 14.5", "M12 21L18.5 14.5", "M12 21V7"],
    stop: ["M7 7h10v10H7z"],
    // PD-1108: 소리 녹음 대화상자의 재생·중지 단추. 참조 캡처의 얇은 외곽선 삼각형·정사각형을 24×24 선으로 옮겼다.
    "audio-play": ["M6 2.8L20.5 12L6 21.2Z"],
    "audio-stop": ["M4 4h16v16H4z"],
    bold: ["M7 4h6a4 4 0 0 1 0 8H7z", "M7 12h7a4 4 0 0 1 0 8H7z"],
    italic: ["M10 4h8", "M6 20h8", "M15 4L9 20"],
    underline: ["M7 4v7a5 5 0 0 0 10 0V4", "M5 20h14"],
    strikethrough: ["M4 12h16", "M16 6.5C15 5 13.5 4.5 12 4.5c-2.5 0-4 1.2-4 3 0 4.5 8 2.5 8 7 0 1.8-1.7 3-4 3-2 0-3.7-.8-4.5-2.2"],
    superscript: ["M4 9l7 10", "M11 9L4 19", "M15 6a2 2 0 1 1 3.4 1.4L15 11h4"],
    subscript: ["M4 6l7 10", "M11 6L4 16", "M15 15a2 2 0 1 1 3.4 1.4L15 20h4"],
    "text-color": ["M5 17L11 4h2l6 13", "M7.5 12h9", "M4 21h16"],
    highlighter: ["M14 4l6 6-8 8H6v-6z", "M4 21h10"],
    "valign-top": ["M8 5h11", "M8 10h11", "M8 15h8", "M8 20h11", "M4 9V4", "M2.2 5.8L4 4l1.8 1.8"],
    "valign-middle": ["M8 5h11", "M8 10h11", "M8 15h8", "M8 20h11", "M4 8V16", "M2.4 9.6L4 8l1.6 1.6", "M2.4 14.4L4 16l1.6-1.6"],
    "valign-bottom": ["M8 5h11", "M8 10h11", "M8 15h8", "M8 20h11", "M4 20V15", "M2.2 18.2L4 20l1.8-1.8"],
    "border-all": ["M4 4h16v16H4z", "M4 12h16", "M12 4v16"],
    "align-left": ["M4 6h16", "M4 10h10", "M4 14h16", "M4 18h10"],
    "align-center": ["M4 6h16", "M7 10h10", "M4 14h16", "M7 18h10"],
    "align-right": ["M4 6h16", "M10 10h10", "M4 14h16", "M10 18h10"],
    "align-justify": ["M4 6h16", "M4 10h16", "M4 14h16", "M4 18h16"],
    "align-distribute": ["M4 6h16", "M4 10h16", "M4 14h16", "M4 18h12", "M18 18h2"],
    "line-spacing": ["M9 6h11", "M9 12h11", "M9 18h11", "M4 8V4", "M2.2 5.8L4 4l1.8 1.8", "M4 16v4", "M2.2 18.2L4 20l1.8-1.8"],
    "list-bullet": [circle(5, 6.5, 1), "M9 6.5h11", circle(5, 12, 1), "M9 12h11", circle(5, 17.5, 1), "M9 17.5h11"],
    // Clean-room 24x24 stroke icons for the ribbon command buttons (2단계 1단계): line drawings replace text glyph icons.
    "list-ordered": ["M4 6h1v5", "M4 11h2", "M4 14.5c0-1 2-1 2 0v.5c0 1-2 1-2 2h2", "M10 6.5h10", "M10 12h10", "M10 17.5h10"],
    "list-checks": ["M3.5 6l1.8 2 3-4", "M11.5 6.5h8.5", "M3.5 12l1.8 2 3-4", "M11.5 12.5h8.5", "M3.5 18l1.8 2 3-4", "M11.5 18.5h8.5"],
    hash: ["M9 4L7 20", "M17 4l-2 16", "M4.5 9h16", "M3.5 15h16"],
    "total-pages": ["M4 4h10l4 4v12H4z", "M14 4v4h4", "M8 12h6", "M8 16h6"],
    "file-name": ["M6 3h8l4 4v14H6z", "M14 3v4h4", "M9 11h6", "M9 15h4", "M9 19h6"],
    "first-page": ["M5 4h14v16H5z", "M9 8h2v8", "M14 8h2v8"],
    "even-odd": ["M4 5h6v6H4z", "M14 5h6v6h-6z", "M4 13h6v6H4z", "M14 13h6v6h-6z"],
    "currency-won": ["M3.5 6l4 12L12 7l4.5 11 4-12", "M5 11h14", "M5 15h14"],
    "decimal-comma": ["M9 7h8", "M9 11h8", "M9 15h8", "M18 14v5", "M18 19c0 1.2-.7 2-2 2.4"],
    "font-increase": ["M3 19L8 5l5 14", "M4.7 14h6.6", "M18 9v8", "M14 13h8"],
    "font-decrease": ["M3 19L8 5l5 14", "M4.7 14h6.6", "M14 13h8"],
    pilcrow: ["M13 4v16", "M17 4v16", "M13 4H9a4 4 0 0 0 0 8h4", "M17 4h2"],
    autocomplete: ["M5 8.5H17Q19 8.5 19 10.5V15Q19 17 17 17H5Q3 17 3 15V10.5Q3 8.5 5 8.5Z", "M6.5 12.7H6.6", "M9.5 12.7H9.6", "M12.5 12.7H12.6", "M17.5 6.5L20.5 3.5", "M17.5 3.5H20.5V6.5"],
    // No source counterpart: kept as stroke shape gallery drawings.
    "shape-cloud-callout": ["M7 15.5A3.4 3.4 0 0 1 7.6 8.8A4.6 4.6 0 0 1 16.4 8.2A3.6 3.6 0 0 1 17.4 15.5Z", "M9.5 15.5L7.5 19.5L12 16.4"],
    "shape-arc": ["M4 18Q12 3 20 18"],
    "shape-wave": ["M4 13C7 6 9 6 12 13S17 20 20 13"],
    "shape-trapezoid": ["M8 5H17L21 19H4Z"],
    "shape-heptagon": ["M12 3.5L19.4 7.6L21 15.7L16 21H8L3 15.7L4.6 7.6Z"],
    "shape-octagon": ["M8 3.5H16L20.5 8V16L16 20.5H8L3.5 16V8Z"],
    "shape-star4": ["M12 3.5L14.6 9.4L20.5 12L14.6 14.6L12 20.5L9.4 14.6L3.5 12L9.4 9.4Z"],
    "shape-star6": ["M12 3.5L14.4 8.1L19.5 7.4L17.2 12L19.5 16.6L14.4 15.9L12 20.5L9.6 15.9L4.5 16.6L6.8 12L4.5 7.4L9.6 8.1Z"],
    "shape-star8": ["M12 3.5L14 8.2L18.5 6.5L16.8 11L21.5 13L16.8 15L18.5 19.5L14 17.8L12 21.5L10 17.8L5.5 19.5L7.2 15L2.5 13L7.2 11L5.5 6.5L10 8.2Z"],
    "shape-cross": ["M9 4H15V9H20V15H15V20H9V15H4V9H9Z"],
    "shape-plaque": ["M6.5 5H17.5L20 12L17.5 19H6.5L4 12Z"],
    image: ["M4 5h16v14H4z", circle(9, 10, 1.5), "M5 17l5-5 3.5 3.5 2.5-2.5 3 4"],
    symbols: [
      "M9.2 20C5.9 18.4 4.5 15.4 4.5 12.3C4.5 8.3 7.8 5.3 12 5.3C16.2 5.3 19.5 8.3 19.5 12.3C19.5 15.4 18.1 18.4 14.8 20",
      "M9.2 20H6V21.5",
      "M14.8 20H18V21.5",
    ],
    equation: ["M4.5 5.5H19.5", "M7.5 5.5V19", "M16.5 5.5V19"],
    footer: ["M4 4h16v16H4z", "M4 15h16"],
    endnote: ["M6 4h12v16H6z", "M9 8h6", "M9 12h6", "M9 16h6", "M4 20h16"],
    styles: ["M4 5h16v5H4z", "M4 14h4.5v5H4z", "M11 14h9v5h-9z"],
    currency: [circle(12, 12, 8.5), "M8 8l2 8 2-6 2 6 2-8", "M8.5 12h7"],
    "decimal-up": ["M4 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0", "M10 6h10", "M10 12h7", "M10 18h10", "M17 17v-4", "M15 15l2-2 2 2"],
    "decimal-down": ["M4 13.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0", "M10 6h10", "M10 12h7", "M10 18h10", "M17 13v4", "M15 17l2 2 2-2"],
    "zoom-in": [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21", "M10.5 8v5", "M8 10.5h5"],
    "zoom-out": [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21", "M8 10.5h5"],
    "fit-width": ["M4 4h16v16H4z", "M7.5 12h9", "M10 9.5L7.5 12l2.5 2.5", "M14 9.5L16.5 12l-2.5 2.5"],
    "fit-page": ["M4 8V4h4", "M16 4h4v4", "M20 16v4h-4", "M8 20H4v-4", "M8.5 7.5h7v9h-7z"],
    // Clean-room 24x24 status bar view switcher icons (spreadsheet, word processor, presentation).
    "view-normal": ["M4 5h16v14H4z", "M4 10h16", "M4 14.5h16", "M9.5 5v14", "M14.5 5v14"],
    "view-page-layout": ["M5 4h14v16H5z", "M5 8h14", "M5 13h14", "M10 8v12"],
    "view-page-break": ["M4 5h16v14H4z", "M12 5v3", "M12 10.5v3", "M12 16v3", "M4 12h3", "M10.5 12h3", "M17 12h3"],
    "view-reading": [
      "M3 6.5C3 5.7 3.7 5 4.5 5H9a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4.5A1.5 1.5 0 0 1 3 15.5z",
      "M21 6.5C21 5.7 20.3 5 19.5 5H15a3 3 0 0 0-3 3v11a2 2 0 0 1 2-2h5.5a1.5 1.5 0 0 0 1.5-1.5z",
    ],
    "view-print": ["M6 4h12v16H6z", "M9 8.5h6", "M9 12h6", "M9 15.5h4"],
    "view-slide-show": ["M4 5h16v10H4z", "M12 15v4", "M8.5 19h7", "M10.5 8.5l4 1.5-4 1.5z"],
    percent: ["M19 5L5 19", circle(7.5, 7.5, 2.5), circle(16.5, 16.5, 2.5)],
    plus: ["M12 4.5V19.5", "M4.5 12H19.5"],
    minus: ["M4.5 12H19.5"],
    "zoom-step-in": ["M7.2 12H16.8", "M12 7.2V16.8"],
    "zoom-step-out": ["M7.2 12H16.8"],
    close: ["M6 6l12 12", "M18 6L6 18"],
    sun: [circle(12, 12, 4), "M12 3v2", "M12 19v2", "M3 12h2", "M19 12h2", "M5.6 5.600l1.4 1.4", "M17 17l1.4 1.4", "M5.6 18.400L7 17", "M17 7l1.4-1.4"],
    moon: ["M20 14.500A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.500z"],
    "file-doc": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 12h7", "M9 15h7", "M9 18h4"],
    "file-pages": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 17.5L14.5 12l1.5 1.5-5.5 5.5H9z"],
    "file-hwp": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M10 11h5", "M12.500 11v1.500", circle(12.500, 16, 2.200)],
    "file-sheet": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 12h7", "M9 16h7", "M12.500 12v8"],
    "file-slide": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 12h7v5H9z"],
    "file-base": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 12h7v6H9z", "M9 15h7", "M11.500 12v6"],
    "file-board": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 11.500h3v2.500H9z", "M13 15.500h3v2.500h-3z", "M12 12.750h2.500v2.750"],
    "file-pdf": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 17c1.500-1.500 2.500-3.500 2.500-5.500 0 2 1 4 3.500 5.500-2-.2-4-.2-6 0z"],
    "file-convert": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M9 13h6", "M13 11l2 2-2 2", "M15 18H9", "M11 16l-2 2 2 2"],
    "file-plus": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M12 12v6", "M9 15h6"],
    "folder-open": ["M3 7h6l2 2h10v10H3z", "M3 19l3-8h17l-3 8"],
    sidebar: ["M4 4h16v16H4z", "M9 4v16"],
    check: ["M5 12l5 5 9-10"],
    "slicer-multi": ["M3.5 6.5l1.8 1.8 3.2-3.2", "M11.5 6.5h8.5", "M3.5 12.5l1.8 1.8 3.2-3.2", "M11.5 12.5h8.5", "M3.5 18.5l1.8 1.8 3.2-3.2", "M11.5 18.5h8.5"],
    "filter-clear": ["M3 5h16l-6 7v6l-4-2v-4z", "M16 15l5 5", "M21 15l-5 5"],
    "indent-increase": ["M4 5h16", "M12 10h8", "M12 14h8", "M4 19h16", "M4 8l4 4-4 4"],
    "indent-decrease": ["M4 5h16", "M12 10h8", "M12 14h8", "M4 19h16", "M8 8l-4 4 4 4"],
    "chevron-left": ["M15 5.5L8.5 12L15 18.5"],
    "switch-vertical": ["M7 4v16", "M4 7l3-3 3 3", "M17 20V4", "M14 17l3 3 3-3"],
    trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13", "M10 11v6", "M14 11v6"],
    "columns-3": ["M4 5h16v14H4z", "M9.33 5v14", "M14.67 5v14"],
    "rotate-cw": ["M20 11a8 8 0 1 0-2.3 5.7", "M20 5v6h-6"],
    "pin-down": ["M6 6h12l-6 11z"],
    "pin-up": ["M6 18h12l-6-11z"],
    "text-box": ["M4 5h16v14H4z", "M8 9h8", "M12 9v6"],
    "chart-bar": ["M4 20h16", "M7 17v-5", "M12 17V7", "M17 17v-9"],
    "quick-analysis": ["M13 3L5 13.5h5.5L10 21l8.5-10.5H13z"],
    grid: ["M4 4h16v16H4z", "M4 9.33h16", "M4 14.67h16", "M9.33 4v16", "M14.67 4v16"],
    ruler: ["M3 8h18v8H3z", "M7 8v4", "M11 8v3", "M15 8v4", "M19 8v3"],
    "arrow-left": ["M19 12H5", "M11 18l-6-6 6-6"],
    monitor: ["M4 5h16v11H4z", "M9 20h6", "M12 16v4"],
    "new-document": ["M6 3h8l4 4v14H6z", "M14 3v4h4", "M12 11v6", "M9 14h6"],
    bookmark: ["M7 4h10v16l-5-3.5L7 20z"],
    watermark: ["M12 3.5c3.5 4 5.5 6.6 5.5 9.5a5.5 5.5 0 0 1-11 0c0-2.9 2-5.5 5.5-9.5z"],
    filter: ["M3.5 5h17l-6.5 7.5V19l-4-2v-4.5z"],
    caption: ["M4 5h16v12H4z", "M7.5 9h9", "M7.5 12.5h6", "M4 17l3 4h10l3-4"],
    printer: ["M7 8V4h10v4", "M5 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1", "M7 14h10v6H7z"],
    "file-export-pdf": ["M6 3h8l5 5v13H6z", "M14 3v5h5", "M12 11v6", "M9.5 14.5L12 17l2.5-2.5"],
    autosum: ["M18 6H7l5.5 6L7 18h11"],
    // Clean-room visibility toggle icons for the slide selection pane (PD-445, PD-475).
    eye: [
      "M2.5 12C4.8 7.8 8.1 6 12 6C15.9 6 19.2 7.8 21.5 12C19.2 16.2 15.9 18 12 18C8.1 18 4.8 16.2 2.5 12Z",
      circle(12, 12, 3),
    ],
    "eye-off": [
      "M9.8 6.3C10.5 6.1 11.2 6 12 6C15.9 6 19.2 7.8 21.5 12C20.5 13.8 19.2 15.2 17.7 16.2",
      "M14.2 17.7C13.5 17.9 12.8 18 12 18C8.1 18 4.8 16.2 2.5 12C3.5 10.2 4.8 8.8 6.3 7.8",
      "M9.88 9.88A3 3 0 0 0 14.12 14.12",
      "M3.5 3.5L20.5 20.5",
    ],
    home: ["M3.5 10.5L12 3.5l8.5 7", "M5.5 9.5V20h13V9.5", "M9.5 20v-5.5h5V20"],
    star: ["M12 3.5l2.6 5.3 5.9.85-4.3 4.15 1.02 5.9L12 16.9l-5.22 2.8 1.02-5.9-4.3-4.15 5.9-.85z"],
    "view-list": ["M4 7h2", "M9 7h11", "M4 12h2", "M9 12h11", "M4 17h2", "M9 17h11"],
    "view-grid": ["M4 4h6.5v6.5H4z", "M13.5 4H20v6.5h-6.5z", "M4 13.5h6.5V20H4z", "M13.5 13.5H20V20h-6.5z"],
    "home-plus": ["M12 5v14", "M5 12h14"],
    // Legacy stroke fallbacks for the start-screen rail; the painted white drawings are in COLOR_ICONS.
    "home-rail-template": ["M4.5 4.2h15v5.2h-15z", "M4.5 11.2h8.8v8.6h-8.8z", "M15 11.2h4.5v8.6h-4.5z"],
    "home-rail-doc": ["M5 6.5H19", "M5 10.2H19", "M5 13.9H19", "M5 17.6H14"],
    "home-rail-pages": ["M15.9 4.1l4 4L10.3 17.7 5.2 18.8l1.1-5.1z", "M11.8 19.6H19.4"],
    "home-rail-hwp": [circle(12, 4.15, 2.2), "M4.2 9.15H19.8", circle(12, 16.15, 4.38)],
    "home-rail-sheet": ["M4.4 5.2h15.2v13.5H4.4z", "M4.4 9.7h15.2", "M4.4 14.2h15.2", "M9.5 5.2v13.5", "M14.5 5.2v13.5"],
    "home-rail-slide": ["M5.8 4.4H18.2A2 2 0 0 1 20.2 6.4V14.2A2 2 0 0 1 18.2 16.2H5.8A2 2 0 0 1 3.8 14.2V6.4A2 2 0 0 1 5.8 4.4Z", "M9.6 7.1L14.6 10.3L9.6 13.5Z"],
    "home-rail-base": ["M4.8 7.1a7.2 2.35 0 1 0 14.4 0a7.2 2.35 0 1 0 -14.4 0", "M4.8 7.1V16.9a7.2 2.35 0 0 0 14.4 0V7.1"],
    "home-rail-board": ["M4.7 4.8h4.1v6.2H4.7z", "M9.95 4.8h4.1v8.8h-4.1z", "M15.2 4.8h4.1v4.8h-4.1z"],
    "home-rail-pdf": ["M3.8 17.2V6.8H6A2.1 2.1 0 0 1 6 11H3.8"],
    "home-rail-convert": ["M5.2 8.4H18.6", "M15.0 4.9L18.6 8.4L15.0 11.9", "M18.8 15.6H5.4", "M9.0 12.1L5.4 15.6L9.0 19.1"],
    // Mail merge record navigator glyphs (1:1 from reference preview/greeting/address-block captures).
    "record-first": ["M6.5 6.5V17.5", "M17.5 6.5L10 12L17.5 17.5Z"],
    "record-prev": ["M15.5 6.5L8.5 12L15.5 17.5Z"],
    "record-next": ["M8.5 6.5L15.5 12L8.5 17.5Z"],
    "record-last": ["M17.5 6.5V17.5", "M6.5 6.5L14 12L6.5 17.5Z"],
    // Clean-room 24x24 symbols for DOC Options > Customize Ribbon > Rename symbol grid (PD-1143).
    "opt-sym-lock": ["M6 10.5h12v9.5H6z", "M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3", circle(12, 15.2, 1)],
    "opt-sym-key": [circle(8.5, 11.5, 3.5), "M11.6 13.4L20 19.5", "M16.2 16.8L18 14.8", "M18.4 18.4L20.2 16.4"],
    "opt-sym-bell": ["M6 16.5h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v4z", "M10 19a2 2 0 0 0 4 0"],
    "opt-sym-flag": ["M6 4v16", "M6 5h11l-2.5 3.5L17 12H6"],
    "opt-sym-pin": ["M9 4h6l-1 5 3 3v2H7v-2l3-3z", "M12 14v6.5"],

  });

  // Colour pictograms: clipboard/format painter and effect-gallery tile drawings. Their colours live only in
  // the SVG layers (not in theme tokens) because they are pictures rather than theme-tinted glyphs (PD-513 draft).
  const FX_GREEN = "#535a39";
  const FX_LIGHT = "#c7ccb2";
  const fxBase = { d: circle(12, 12, 10.5), fill: FX_GREEN, stroke: "none" };
  const fxLine = (d, extra) => ({ d, fill: "none", stroke: FX_LIGHT, width: 1.8, cap: "round", join: "round", ...extra });
  const fxFill = (d, fill = FX_LIGHT) => ({ d, fill, stroke: "none" });

  // Reference-style ribbon pictograms (measured from the reference screenshots, screenshots only). Neutral lines use the
  // existing UI text tokens so both themes stay readable; accent fills are the reference screenshot colours (PD-513 draft).
  const INK = "var(--ui-text)";
  const MUTED = "var(--ui-text-muted)";
  const PAL = "var(--ui-surface)";
  const BLUE = "#357bff";
  const BLUE_L = "#5490ff";
  const NAVY = "#2b4c7e";
  const GREEN = "#3f9a48";
  const GREEN_L = "#4aa653";
  const RED = "#e5483f";
  const ORANGE = "#e87a1f";
  const YELLOW = "#f6e04c";
  const SKY = "#3d7be0";
  const ink = (d, width = 1.6) => ({ d, fill: "none", stroke: INK, width, cap: "round", join: "round" });
  const ink2 = (d, stroke, width = 1.5) => ({ d, fill: "none", stroke, width, cap: "round", join: "round" });
  const fill = (d, color) => ({ d, fill: color, stroke: "none" });
  const shape = (d, color, stroke, width = 1.3) => ({ d, fill: color, stroke, width, cap: "round", join: "round" });
  const COMMENT_BUBBLE = "M20.5 14.75V12.2678C21.051 11.9806 21.5557 11.6168 22 11.1904V14.75C22 16.5449 20.5449 18 18.75 18H13.0125L7.99868 21.7507C7.44585 22.1642 6.6625 22.0512 6.24901 21.4984C6.08736 21.2822 6 21.0196 6 20.7499L5.99921 18H5.25C3.45507 18 2 16.5449 2 14.75V6.25C2 4.45507 3.45507 3 5.25 3H12.0218C11.7253 3.46321 11.4858 3.96653 11.3135 4.5H5.25C4.2835 4.5 3.5 5.2835 3.5 6.25V14.75C3.5 15.7165 4.2835 16.5 5.25 16.5H7.49879L7.49986 20.2506L12.5135 16.5H18.75C19.7165 16.5 20.5 15.7165 20.5 14.75Z";
  const NOTE_GLYPH = "M17.75 3C19.5449 3 21 4.45507 21 6.25V13.1287C21 13.7254 20.7629 14.2977 20.341 14.7197L14.7197 20.341C14.2977 20.7629 13.7254 21 13.1287 21H6.25C4.45507 21 3 19.5449 3 17.75V6.25C3 4.45507 4.45507 3 6.25 3H17.75ZM17.75 4.5H6.25C5.2835 4.5 4.5 5.2835 4.5 6.25V17.75C4.5 18.7165 5.2835 19.5 6.25 19.5H13V16.25C13 14.517 14.3565 13.1008 16.0656 13.0051L16.25 13H19.5V6.25C19.5 5.2835 18.7165 4.5 17.75 4.5ZM18.439 14.5H16.25C15.3318 14.5 14.5788 15.2071 14.5058 16.1065L14.5 16.25V18.439L18.439 14.5Z";
  const LOCK_GLYPH = "M12 1C14.7614 1 17 3.23858 17 6V8.00977C18.6781 8.13743 20 9.5392 20 11.25V18.75C20 20.5449 18.5449 22 16.75 22H7.25C5.45507 22 4 20.5449 4 18.75V11.25C4 9.5392 5.3219 8.13743 7 8.00977V6C7 3.23858 9.23858 1 12 1ZM7.25 9.5C6.2835 9.5 5.5 10.2835 5.5 11.25V18.75C5.5 19.7165 6.2835 20.5 7.25 20.5H16.75C17.7165 20.5 18.5 19.7165 18.5 18.75V11.25C18.5 10.2835 17.7165 9.5 16.75 9.5H7.25ZM12 13.75C12.6904 13.75 13.25 14.3096 13.25 15C13.25 15.6904 12.6904 16.25 12 16.25C11.3096 16.25 10.75 15.6904 10.75 15C10.75 14.3096 11.3096 13.75 12 13.75ZM12 2.5C10.067 2.5 8.5 4.067 8.5 6V8H15.5V6C15.5 4.067 13.933 2.5 12 2.5Z";
  // Paper orientation command: 24x24 MIT source path 1:1 (mismatch 0), see THIRD_PARTY_NOTICES.md.
  const PAPER_ORIENTATION_ICON = {
    layers: [
      fill("M6.75 4C6.33579 4 6 4.33579 6 4.75C6 5.16421 6.33579 5.5 6.75 5.5H8.25C8.66421 5.5 9 5.16421 9 4.75C9 4.33579 8.66421 4 8.25 4H6.75ZM3.5 8.75C3.5 8.33579 3.16421 8 2.75 8C2.33579 8 2 8.33579 2 8.75V10.25C2 10.6642 2.33579 11 2.75 11C3.16421 11 3.5 10.6642 3.5 10.25V8.75ZM3.9 11C2.85066 11 2 11.8507 2 12.9V18.1C2 19.1493 2.85066 20 3.9 20H14.1C15.1493 20 16 19.1493 16 18.1V12.9C16 11.8507 15.1493 11 14.1 11H12.25C12.6642 11 13 10.6642 13 10.25V8.75C13 8.33579 12.6642 8 12.25 8C11.8358 8 11.5 8.33579 11.5 8.75V10.25C11.5 10.6642 11.8358 11 12.25 11H3.9ZM3.5 12.9C3.5 12.6791 3.67909 12.5 3.9 12.5H14.1C14.3209 12.5 14.5 12.6791 14.5 12.9V18.1C14.5 18.3209 14.3209 18.5 14.1 18.5H3.9C3.67909 18.5 3.5 18.3209 3.5 18.1V12.9ZM3.75 5.5C3.61193 5.5 3.5 5.61193 3.5 5.75V6.25C3.5 6.66421 3.16421 7 2.75 7C2.33579 7 2 6.66421 2 6.25V5.75C2 4.7835 2.7835 4 3.75 4H4.25C4.66421 4 5 4.33579 5 4.75C5 5.16421 4.66421 5.5 4.25 5.5H3.75ZM11.5 5.75C11.5 5.61193 11.3881 5.5 11.25 5.5H10.75C10.3358 5.5 10 5.16421 10 4.75C10 4.33579 10.3358 4 10.75 4H11.25C12.2165 4 13 4.7835 13 5.75V6.25C13 6.66421 12.6642 7 12.25 7C11.8358 7 11.5 6.66421 11.5 6.25V5.75ZM17 16.0756C17 16.5601 17.419 16.9453 17.8879 16.8234C20.2535 16.2083 22 14.0581 22 11.5C22 8.80915 20.0676 6.56964 17.5149 6.09344L17.8194 5.73811C18.089 5.42361 18.0526 4.95014 17.7381 4.68057C17.4236 4.411 16.9501 4.44743 16.6806 4.76192L15.1806 6.51192C14.9398 6.79279 14.9398 7.20724 15.1806 7.48811L16.6806 9.23811C16.9501 9.5526 17.4236 9.58902 17.7381 9.31946C18.0526 9.04989 18.089 8.57641 17.8194 8.26192L17.2221 7.56501C19.0866 7.90493 20.5 9.5374 20.5 11.5C20.5 13.3298 19.2714 14.8726 17.5941 15.3485C17.2607 15.4431 17 15.7291 17 16.0756Z", INK),
    ],
  };
  // Pen lasso command (PD-1098): 24x24 MIT source path 1:1 across every format pen tab, see THIRD_PARTY_NOTICES.md.
  const PEN_LASSO_ICON = {
    layers: [
      fill("M9.7 2.27a10 10 0 0 1 4.6 0 .75.75 0 1 1-.35 1.46 8.5 8.5 0 0 0-3.9 0 .75.75 0 1 1-.35-1.46M7.77 3.74c.22.35.11.81-.24 1.03a8.6 8.6 0 0 0-2.76 2.76.75.75 0 1 1-1.28-.79A10 10 0 0 1 6.74 3.5a.75.75 0 0 1 1.03.25m8.46 0a.75.75 0 0 1 1.03-.25c1.32.82 2.43 1.93 3.25 3.25a.75.75 0 1 1-1.28.8 8.6 8.6 0 0 0-2.76-2.77.75.75 0 0 1-.24-1.03M3.17 9.14c.4.1.65.5.56.9a8.5 8.5 0 0 0 0 3.91.75.75 0 1 1-1.46.35 10 10 0 0 1 0-4.6c.09-.4.5-.65.9-.56m17.66 0c.4-.09.81.16.9.56a10 10 0 0 1 0 4.6.75.75 0 1 1-1.46-.35 8.5 8.5 0 0 0 0-3.9c-.09-.4.16-.81.56-.9m-17.1 7.09a.75.75 0 0 1 1.04.24 8.6 8.6 0 0 0 2.76 2.76.75.75 0 0 1-.79 1.28 10 10 0 0 1-3.25-3.25.75.75 0 0 1 .25-1.03m16.7.86a.75.75 0 1 0-1.35-.68l-.02.04a5 5 0 0 1-.36.59c-.22.33-.54.77-.96 1.22A7 7 0 0 0 13 16.25c-2.35 0-3.99 1.2-3.99 2.88C9.01 20.8 10.65 22 13 22c1.94 0 3.5-.75 4.66-1.65a12 12 0 0 1 1.39 2.16l.01.04a.75.75 0 0 0 1.37-.6c-.08-.19 0 0 0 0v-.03l-.12-.24a12 12 0 0 0-1.54-2.33 11 11 0 0 0 1.62-2.2l.02-.04v-.02zm-7.43.66c1.43 0 2.64.65 3.62 1.51A6 6 0 0 1 13 20.5c-1.97 0-2.49-.92-2.49-1.37s.52-1.38 2.49-1.38", INK),
    ],
  };

  const COLOR_ICONS = ({
    // Clipboard and brush redraws measured from the reference screenshots; the orange accents use the shared
    // ribbon ORANGE token, with brown #41320b, warm white #e5e5eb, grey #6f6f6f and dark board fill #1a1a1b.
    // The same drawing paints in both themes.
    paste: {
      layers: [
        { d: "M7.2 5.4H20.4Q21.2 5.4 21.2 6.2V19.6Q21.2 20.4 20.4 20.4H7.2Q6.4 20.4 6.4 19.6V6.2Q6.4 5.4 7.2 5.4Z", fill: "#1a1a1b", stroke: ORANGE, width: 1.35, join: "round" },
        { d: "M7.7 6.5H19.9Q20.1 6.5 20.1 6.7V19.1Q20.1 19.3 19.4 19.3H7.7Q7.5 19.3 7.5 19.1V6.7Q7.5 6.5 7.7 6.5Z", fill: "none", stroke: "#e5e5eb", width: 0.75, join: "round" },
        { d: "M11.4 5.7V4.3H12.2L12.6 2.8Q12.75 2.1 13.45 2.1H14.75Q15.45 2.1 15.6 2.8L16 4.3H16.8V5.7Z", fill: "#41320b", stroke: ORANGE, width: 1.25, join: "round" },
        { d: "M3 10H13.6V21.8H3Z", fill: "#1a1a1b", stroke: "#e5e5eb", width: 1.15, join: "round" },
        { d: "M5.4 13.6H11.2", fill: "none", stroke: "#989898", width: 1.1, cap: "round" },
        { d: "M5.4 15.9H11.2", fill: "none", stroke: "#989898", width: 1.1, cap: "round" },
        { d: "M5.4 18.2H11.2", fill: "none", stroke: "#989898", width: 1.1, cap: "round" },
      ],
    },
    cut: {
      layers: [
        { d: "M7 1.7L15 16.5", fill: "none", stroke: "#b4b4b4", width: 1.8, cap: "round" },
        { d: "M17 1.7L9 16.5", fill: "none", stroke: "#909090", width: 1.8, cap: "round" },
        { d: circle(7.67, 19, 2.8), fill: "none", stroke: "#6f6f6f", width: 1.9 },
        { d: circle(16.33, 19, 2.8), fill: "none", stroke: "#6f6f6f", width: 1.9 },
        { d: "M5.5 17.6A2.5 2.5 0 0 1 7.8 16.9", fill: "none", stroke: "#aeb0ae", width: 0.7, cap: "round" },
        { d: "M14.1 17A2.5 2.5 0 0 1 16.5 17.6", fill: "none", stroke: "#aeb0ae", width: 0.7, cap: "round" },
      ],
    },
    copy: {
      layers: [
        { d: "M10.8 2.8H21.2Q22 2.8 22 3.6V15.2Q22 16.2 21 16.2H10.8Q10 16.2 10 15.2V3.6Q10 2.8 10.8 2.8Z", fill: "#c9c9c9", stroke: "#747474", width: 1.15, join: "round" },
        { d: "M2 22V7.4H14V22Z", fill: "#ffffff", stroke: "#777777", width: 1.2, join: "round" },
        { d: "M5.8 12.7H10.6", fill: "none", stroke: "#8a8a8a", width: 1.15, cap: "round" },
        { d: "M5.8 16.7H10.6", fill: "none", stroke: "#8a8a8a", width: 1.15, cap: "round" },
      ],
    },
    paintbrush: {
      layers: [
        { d: "M8.7 7L3 11L6 13.3L9.7 12L6.3 14.7L12.3 20.7L18 16.3Z", fill: "#6d4930", stroke: ORANGE, width: 1.4, join: "round" },
        { d: "M12.7 3.5C11.3 3.5 10.2 4.4 9.8 5.5C9.5 6.2 9.4 6.5 9.7 6.8L18.4 14.8C19.4 14.8 20.5 14 20.9 13C21.2 12.2 20.4 11.2 19.4 10.5C18.4 9.8 18.2 9.2 19 8.3C20 7.2 21 6.2 21.3 5.3C21.5 4.5 21.2 3.8 20.4 3.5C19.6 3.2 18.8 3.5 18.2 4.1C17.4 4.9 16.4 6 15.3 6C14.3 6 13.4 4.9 12.7 3.5Z", fill: "#b56f28", stroke: ORANGE, width: 1.2, join: "round" },
      ],
    },
    // Effect-gallery tiles: muted olive-green disc with a light symbol (none uses the blue-grey disc).
    "anim-fx-none": { layers: [{ d: circle(12, 12, 10.5), fill: "#4d5d6a", stroke: "none" }] },
    "anim-fx-appear": {
      layers: [fxBase, fxFill(circle(12, 12, 2.1)), fxLine("M12 6.2V8.5"), fxLine("M12 15.5V17.8"), fxLine("M6.2 12H8.5"), fxLine("M15.5 12H17.8"), fxLine("M7.9 7.9L9.5 9.5"), fxLine("M14.5 14.5L16.1 16.1"), fxLine("M16.1 7.9L14.5 9.5"), fxLine("M9.5 14.5L7.9 16.1")],
    },
    "anim-fx-fade": {
      layers: [fxBase, fxFill("M12 2.4A9.6 9.6 0 0 0 12 21.6Z", "#8d9663"), fxLine("M12 4.6V19.4", { width: 1.2, stroke: FX_GREEN })],
    },
    "anim-fx-fly": {
      layers: [fxBase, fxLine("M12 16.5V7.4"), fxLine("M9 10.4L12 7.4L15 10.4"), fxFill("M8 18.2H8.8V20H8Z"), fxFill("M11.6 18.2H12.4V20H11.6Z"), fxFill("M15.2 18.2H16V20H15.2Z")],
    },
    "anim-fx-float": {
      layers: [fxBase, fxLine("M12 17.5V7.4", { width: 2 }), fxLine("M8.6 10.8L12 7.4L15.4 10.8", { width: 2 }), fxLine("M8.5 17.5H15.5", { width: 1.5 })],
    },
    "anim-fx-split": {
      layers: [fxBase, fxFill("M11 2.2H13V21.8H11Z", FX_LIGHT)],
    },
    "anim-fx-wipe": {
      layers: [fxBase, fxFill("M5.3 12L12 5.3V18.7Z", "#98a16d"), fxLine("M5.2 12H7.4", { width: 1.2, stroke: FX_GREEN })],
    },
    "anim-fx-shape": {
      layers: [fxBase, fxLine("M8.6 8.6H15.4V15.4H8.6Z", { width: 1.7 })],
    },
    "anim-fx-wheel": {
      layers: [fxBase, fxLine("M12 6.8V12L15.5 14", { width: 1.8 }), fxLine("M9.8 7.6L8.6 5.9", { width: 1.2 }), fxLine("M14.2 7.6L15.4 5.9", { width: 1.2 })],
    },
    "anim-fx-blinds": {
      layers: [fxBase, fxLine("M6.8 9H17.2"), fxLine("M6.8 12H17.2"), fxLine("M6.8 15H17.2")],
    },
    "anim-fx-swivel": {
      layers: [fxBase, fxLine("M8.2 12A3.8 6.2 0 1 0 15.8 12A3.8 6.2 0 1 0 8.2 12"), fxLine("M8.1 8.1L8.4 10.1L10.4 9.8", { width: 1.3 })],
    },
    "anim-fx-zoom": {
      layers: [fxBase, fxLine(circle(10.2, 10.2, 3.4)), fxLine("M13 13L16.6 16.6"), fxLine("M10.2 8.5V11.9"), fxLine("M8.5 10.2H11.9")],
    },
    "anim-fx-spin": {
      layers: [fxBase, fxLine("M7.8 14.6A5.2 5.2 0 1 0 9.8 8.1"), fxLine("M7.4 11.1L9.9 8.1L12.1 11.2", { width: 1.3 })],
    },
    // PD-1132 / PD-1134: align the five entrance gallery tiles with reference-app entrance gallery captures
    // inside the sibling two-tone green set (#D8F0E3 / #107C41 / #2B303A / #FFFFFF, 1.6px).
    "anim-fx-checkerboard": {
      layers: [
        { d: "M12 3.8L14.2 9.3L20.2 9.7L15.6 13.6L17.1 19.4L12 16.2L6.9 19.4L8.4 13.6L3.8 9.7L9.8 9.3Z", fill: "#D8F0E3", stroke: "none" },
        { d: "M6.9 10.7L5 10.7L3.8 9.7L6.9 9.5ZM10.3 10.7L10.3 8.1L10.6 7.3L13.4 7.3L13.7 8.1L13.7 10.7ZM17.1 10.7L17.1 9.5L20.2 9.7L19 10.7ZM10.3 10.7L10.3 14.1L8.3 14.1L8.4 13.6L6.9 12.3L6.9 10.7ZM13.7 14.1L13.7 10.7L17.1 10.7L17.1 12.3L15.6 13.6L15.7 14.1ZM10.3 14.1L13.7 14.1L13.7 17.3L12 16.2L10.3 17.3ZM9.9 17.5L6.9 19.4L7.4 17.5ZM16.6 17.5L17.1 19.4L14.1 17.5Z", fill: "#107C41", stroke: "none" },
        { d: "M12 3.8L14.2 9.3L20.2 9.7L15.6 13.6L17.1 19.4L12 16.2L6.9 19.4L8.4 13.6L3.8 9.7L9.8 9.3Z", fill: "none", stroke: "#107C41", width: 1.6, cap: "round", join: "round" },
      ],
    },
    "anim-fx-random-bar": {
      layers: [
        { d: "M12 4.8L13.9 9.4L18.8 9.8L15 13L16.2 17.8L12 15.2L7.8 17.8L9 13L5.2 9.8L10.1 9.4Z", fill: "#D8F0E3", stroke: "#107C41", width: 1.6 },
        { d: "M5 8.5H15.5M8.5 12H19M5.5 15.5H14", fill: "none", stroke: "#2B303A", width: 1.6 },
      ],
    },
    "anim-fx-wedge": {
      layers: [
        { d: "M12 3.8L14.2 9.3L12 12.4L9.8 9.3Z", fill: "#FFFFFF", stroke: "none" },
        { d: "M12 12.4L14.2 9.3L20.2 9.7L15.6 13.6L17.1 19.4L12 16.2L6.9 19.4L8.4 13.6L3.8 9.7L9.8 9.3Z", fill: "#D8F0E3", stroke: "none" },
        { d: "M9.8 9.3L12 12.4L14.2 9.3", fill: "none", stroke: "#2B303A", width: 1.6, cap: "round", join: "round" },
        { d: "M12 3.8L14.2 9.3L20.2 9.7L15.6 13.6L17.1 19.4L12 16.2L6.9 19.4L8.4 13.6L3.8 9.7L9.8 9.3Z", fill: "none", stroke: "#107C41", width: 1.6, cap: "round", join: "round" },
      ],
    },
    "anim-fx-bounce": {
      layers: [
        { d: "M9 3.9L10.5 7.5L14.4 7.8L11.4 10.3L12.3 14.1L9 12.1L5.7 14.1L6.6 10.3L3.6 7.8L7.5 7.5Z", fill: "#D8F0E3", stroke: "#107C41", width: 1.6 },
        { d: "M9 19.5Q12.5 11.5 15.5 19.5Q17.5 15 19.8 19.5", fill: "none", stroke: "#2B303A", width: 1.6 },
      ],
    },
    "anim-fx-grow-and-turn": {
      layers: [
        { d: "M6.8 11.5L7.7 13.7L10 13.9L8.2 15.4L8.8 17.6L6.8 16.4L4.8 17.6L5.4 15.4L3.6 13.9L5.9 13.7Z", fill: "#D8F0E3", stroke: "#107C41", width: 1.4 },
        { d: "M15.4 7.2L16.8 10.6L20.5 10.9L17.7 13.3L18.6 16.9L15.4 15L12.2 16.9L13.1 13.3L10.3 10.9L14 10.6Z", fill: "#D8F0E3", stroke: "#107C41", width: 1.6 },
        { d: "M6.5 9.2A5.2 5.2 0 0 1 13 5.2M11 3.8L13.4 5.2L11.6 7.2", fill: "none", stroke: "#2B303A", width: 1.5 },
      ],
    },
    // DOC layout tab: reference page/object pictograms with blue/green/red accents on a dark page plate.
    "layout-margins": { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), ink2("M8.5 6.5H15.5V17.5H8.5Z", BLUE, 1.5), ink2("M8.5 4.2V6.5 M15.5 4.2V6.5 M8.5 17.5V19.8 M15.5 17.5V19.8 M7 9.5H8.5 M7 15H8.5 M15.5 9.5H17 M15.5 15H17", BLUE, 1.3)] },
    "layout-orientation": PAPER_ORIENTATION_ICON,
    "layout-size": { layers: [ink("M7 5H16.5L19.5 8V20H7Z", 1.6), ink("M16.5 5V8H19.5", 1.3), ink2("M6.5 3H19.5 M6.5 2V4.2 M19.5 2V4.2 M4 5.5V19.5 M3 5.5H5 M3 19.5H5", BLUE, 1.4)] },
    "layout-columns": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink2("M8 7.5H11 M13 7.5H16 M8 10H11 M13 10H16 M8 12.5H11 M13 12.5H16 M8 15H11 M13 15H16 M8 17.5H11 M13 17.5H16", BLUE, 1.4)] },
    "layout-breaks": { layers: [ink("M7 3.5H19V8.5H7Z M7 12H19V19.5H11L7 15.5Z", 1.6), ink("M11 19.5V15.5H7", 1.3), ink2("M10 6H16 M10 13.8H16", MUTED, 1.2), ink2("M2.8 10L5 12.2L2.8 14.4", RED, 1.6)] },
    "layout-line-numbers": { layers: [ink("M6 2.5H16.5L19 5V21.5H6Z", 1.6), ink("M16.5 2.5V5H19", 1.3), ink2("M10 4.5V5.5 M10 7V8 M10 9.5V10.5 M10 12V13 M10 14.5V15.5 M10 17V18 M10 19.5V20.5", MUTED, 1.2), ink2("M7.8 6.5V9 M7.4 11.4Q7.7 10.3 8.4 10.3Q9.2 10.3 9.2 11.1Q9.2 11.8 7.4 13H9.3 M7.4 14.4H8.2Q9.2 14.4 9.2 15.1Q9.2 15.8 8.2 15.8H7.4 M7.4 14.4Q8.7 14.2 9.1 14.9", BLUE, 1.1), ink2("M11.5 7H17 M11.5 10H17 M11.5 13H17 M11.5 16H17 M11.5 19H17", INK, 1.2)] },
    "layout-page-setup": { layers: [ink("M6 2.5H16.5L19 5V21.5H6Z", 1.6), ink("M16.5 2.5V5H19", 1.3), fill(circle(14, 12.8, 3.5), BLUE), fill(circle(14, 12.8, 1.5), PAL), ink2("M14 7.4V9 M14 16.6V18.2 M9 12.8H10.4 M17.6 12.8H19 M10.5 9.3L11.5 10.3 M16.5 15.3L17.5 16.3 M17.5 9.3L16.5 10.3 M11.5 15.3L10.5 16.3", BLUE, 1.4)] },
    "layout-wrap": { layers: [ink2("M4 5H20 M4 7.5H20 M4 16.5H20 M4 19H20", BLUE, 1.5), ink("M7 14.5V11.8A5 5 0 0 1 17 11.8V14.5", 1.7)] },
    "layout-forward": { layers: [ink2(circle(15.5, 15.5, 5.2), MUTED, 1.6), fill("M4.5 4.5H14.5V14.5H4.5Z", NAVY), ink2("M4.5 4.5H14.5V14.5H4.5Z", BLUE_L, 1.2)] },
    "layout-backward": { layers: [fill("M4.5 4.5H14.5V14.5H4.5Z", NAVY), ink2("M4.5 4.5H14.5V14.5H4.5Z", BLUE_L, 1.2), fill(circle(15.5, 15.5, 5.2), PAL), ink(circle(15.5, 15.5, 5.2), 1.6)] },
    "layout-align": { layers: [ink("M3.2 3.2V20.8", 1.6), ink("M6.5 4.5H18.5V9H6.5Z M6.5 12H14.5V16.5H6.5Z", 1.6), ink2("M20.5 18.8H6.8 M10 15.4L6.8 18.8L10 22.2", BLUE, 1.6)] },
    "layout-group": { layers: [ink("M6.5 4.5H17.5V19.5H6.5Z", 1.4), ink("M8.5 8H16V15.5H8.5Z M11 10.5H18.5V17.5H11Z", 1.4), fill("M4.8 3.8H6.4V5.4H4.8Z M17.6 3.8H19.2V5.4H17.6Z M4.8 18.6H6.4V20.2H4.8Z M17.6 18.6H19.2V20.2H17.6Z", INK)] },
    "layout-rotate": { layers: [ink("M5 18.5H15V13.5", 1.6), fill("M17.5 5.5H20.5V18.5H17.5Z", NAVY), ink2("M17.5 5.5H20.5V18.5H17.5Z", BLUE_L, 1.1), ink2("M5 14C5 9.5 8.5 6.5 13 6.5H16 M13.8 4.3L16 6.5L13.8 8.7", BLUE, 1.6)] },
    "layout-select-pane": { layers: [ink("M5 6.5V4.5H7.5 M16.5 4.5H19V6.5 M19 17.5V19.5H16.5 M7.5 19.5H5V17.5", 1.4), ink2("M10 4.8H13.5 M5 10V13.5 M19 10V13.5 M10 19.2H13.5", MUTED, 1.1), shape("M9.2 8L18 14.5L13.8 15.5L16 19.8L14 20.8L11.8 16.4L9.2 19Z", PAL, INK, 1.3)] },
    "layout-settings": { layers: [ink("M5.5 2.5H16.5L19.5 5.5V21.5H5.5Z", 1.6), ink("M16.5 2.5V5.5H19.5", 1.3), ink2("M5.5 13.5H19.5", BLUE, 1.6), ink2("M5.5 18H19.5", BLUE, 1.6), fill(circle(13.5, 9.5, 3.2), BLUE), fill(circle(13.5, 9.5, 1.3), PAL), ink2("M13.5 4.8V6 M13.5 13V14.2 M8.8 9.5H10 M17 9.5H18.2 M10.2 6.2L11 7 M16 12L16.8 12.8 M16.8 6.2L16 7 M11 12L10.2 12.8", BLUE, 1.3)] },
    "layout-position": { layers: [ink("M5 3.5H16L19 6.5V20.5H5Z", 1.6), ink("M16 3.5V6.5H19", 1.2), ink2("M7.5 9.5H15 M7.5 12.5H13", MUTED, 1.2), shape("M11 13.5H16.5V18H11Z", SKY, BLUE, 1.2), fill("M7.5 16.5H9.5V18.5H7.5Z", BLUE_L)] },
    "font-size-up": { layers: [ink("M4 20L10.5 5H13.5L20 20 M6.8 15.2H17.2", 1.6), fill("M18.4 4.6L21.6 9.2H15.2Z", MUTED)] },
    "font-size-down": { layers: [ink("M4 20L10.5 5H13.5L20 20 M6.8 15.2H17.2", 1.6), fill("M15.2 6.4H21.6L18.4 11Z", MUTED)] },
    "font-dialog": { layers: [ink("M6 3H4.2V9H6 M18 3H19.8V9H18", 1.2), ink("M7 4.4H9.4V7.8 M10.6 4V8.8 M10.6 6.4H12.2", 1.25), ink("M6.5 21L12 10.5L17.5 21 M8.7 17H15.3", 1.5)] },
    "text-case-symbol": { layers: [ink("M3 16L7 5H9.4L13.4 16 M4.7 12.3H11.7", 1.5), ink2("M11.6 15.8C12.2 19.4 14.4 20.8 17.4 20.8", BLUE, 1.5), ink2("M15.6 18.8L17.7 20.8L15.6 22.4", BLUE, 1.5), ink2("M22 17.4V22 M22 19.6C21.5 17.8 18.6 18 18.6 19.7C18.6 21.5 22 20.6 22 22.3C22 23.6 19 23.4 18.4 22.2", BLUE, 1.3)] },
    "enclosed-character": { layers: [ink(circle(12, 12, 8.4), 1.5), ink2("M14.6 11.4V15.6 M14.6 13.2C13.6 11.2 9.8 11.6 9.8 14C9.8 16.4 14.6 15.4 14.6 18.2C14.6 20.2 10.3 20.1 9.5 18.8", INK, 1.6)] },
    "emphasis-dot": { layers: [ink("M4.5 21L12 8.5L19.5 21 M7.3 17.2H16.7", 1.6), fill(circle(12, 4.6, 1.95), INK)] },
    "text-effects-glow": { layers: [{ d: "M4.5 20.5L11 6L17.5 20.5 M7 15.6H15", stroke: BLUE_L, width: 4.2, opacity: 0.3, join: "round" }, ink2("M4.5 20.5L11 6L17.5 20.5 M7 15.6H15", BLUE, 1.9)] },
    "character-spacing": { layers: [ink(circle(4.8, 10.8, 1.9), 1.25), ink("M6.7 9V12.6", 1.25), ink("M9.4 6.4V12.6 M9.4 9.8C10.2 8.6 12 8.8 12 10.8C12 12.8 10.2 13 9.4 11.8", 1.25), ink("M16.6 9.6C14.6 8.6 13.8 10 13.8 10.8C13.8 12.6 15.4 13 16.6 12.2", 1.25), ink2("M4 17.4H17.8 M6.4 15.4L4 17.4L6.4 19.4 M15.4 15.4L17.8 17.4L15.4 19.4", BLUE, 1.5)] },
    "paragraph-spacing": { layers: [ink("M9.5 5H20 M9.5 12H20 M9.5 19H20", 1.6), ink2("M4 4.5V19.5 M2.2 6.7L4 4.5L5.8 6.7 M2.2 17.3L4 19.5L5.8 17.3", BLUE, 1.6)] },
    "paragraph-spacing-after": { layers: [ink("M9.5 5H20 M9.5 12H20 M9.5 19H20", 1.6), ink2("M4 4V10 M2.2 8L4 10L5.8 8", BLUE, 1.6), ink2("M4 20V14 M2.2 16L4 14L5.8 16", BLUE, 1.6)] },
    "para-borders": { layers: [fill(circle(5, 5.5, 1), INK), fill(circle(9.6, 5.5, 1), INK), fill(circle(14.2, 5.5, 1), INK), fill(circle(18.8, 5.5, 1), INK), fill(circle(5, 10.3, 1), INK), fill(circle(9.6, 10.3, 1), INK), fill(circle(14.2, 10.3, 1), INK), fill(circle(18.8, 10.3, 1), INK), fill(circle(5, 15.1, 1), INK), fill(circle(9.6, 15.1, 1), INK), fill(circle(14.2, 15.1, 1), INK), fill(circle(18.8, 15.1, 1), INK), fill("M4 19.2H20V21.6H4Z", BLUE)] },
    shading: { layers: [shape("M8.2 4.2L18.6 9.6L15.4 16L5 10.6Z", PAL, INK, 1.6), fill("M8.2 4.2L12.2 2.6L20.4 6.8L18.6 9.6Z", MUTED), shape("M0 19.2H24V24.2H0Z", "#1a1a1b", MUTED, 0.9)] },
    "list-bullet": { layers: [fill(circle(5, 5.5, 1.9), BLUE), ink("M9.5 5.5H20.5", 1.5), fill(circle(5, 12, 1.9), BLUE), ink("M9.5 12H20.5", 1.5), fill(circle(5, 18.5, 1.9), BLUE), ink("M9.5 18.5H20.5", 1.5)] },
    "list-ordered": { layers: [ink2("M4.2 6.4V11 M3.4 6.5L4.4 5.7", BLUE, 1.35), ink2("M10.5 6.5H20.5", INK, 1.5), ink2("M3.4 13C3.4 11.8 5.8 11.8 5.8 13.4C5.8 14.7 3.4 15.6 3.4 16.5H5.9", BLUE, 1.35), ink2("M10.5 12H20.5", INK, 1.5), ink2("M3.5 18.6C5.5 18 6.3 19.3 5.5 20.1C6.7 20.5 6.3 22.2 3.6 21.7", BLUE, 1.35), ink2("M10.5 17.5H20.5", INK, 1.5)] },
    "list-multilevel": { layers: [fill(circle(4.5, 6.5, 1.35), BLUE), ink2("M8.5 6.5H20", INK, 1.8), ink2("M6.8 11.6H8.6", BLUE, 1.35), ink2("M10.5 12H20", INK, 1.8), ink2("M8.8 17.5H12V21.5H8.8Z M8.8 17.5H10.4A1.4 1.4 0 0 1 10.4 20.3 M8.8 19H11", BLUE, 1.3), ink2("M14 17.5H20", INK, 1.8)] },
    "ribbon-collapse": { layers: [ink("M6 4V20 M6 4H13.5 M6 20H13.5", 1.6), ink2("M11.8 9.5L16.2 12L11.8 14.5", MUTED, 1.5)] },
    "indent-decrease": { layers: [ink("M4 5H20 M11 10H20 M11 14H20 M4 19H20", 1.7), ink2("M10 12H3 M5.5 9.5L3 12L5.5 14.5", BLUE, 1.6)] },
    "indent-increase": { layers: [ink("M4 5H20 M11 10H20 M11 14H20 M4 19H20", 1.7), ink2("M3 12H10 M7.5 9.5L10 12L7.5 14.5", BLUE, 1.6)] },
    "text-direction": { layers: [ink("M5.5 5V19 M18.5 5V19", 1.7), ink2("M15.2 9H8.8 M10.8 7L8.8 9L10.8 11", BLUE, 1.6), ink2("M8.8 15H15.2 M13.2 13L15.2 15L13.2 17", BLUE, 1.6)] },
    "align-distribute": { layers: [ink("M3.5 8V20 M20.5 8V20 M5.5 11H18.5 M5.5 14.5H18.5 M5.5 18H18.5", 1.7), ink2("M4 4.8H20 M7 2.8L4 4.8L7 6.8 M17 2.8L20 4.8L17 6.8", BLUE, 1.5)] },
    "line-spacing": { layers: [ink("M10 6H20 M10 12H20 M10 18H20", 1.8), ink2("M5 4.5V19.5 M3.2 6.7L5 4.5L6.8 6.7 M3.2 17.3L5 19.5L6.8 17.3", BLUE, 1.5)] },
    subscript: { layers: [ink("M3.5 6.5L9.5 16 M9.5 6.5L3.5 16", 1.7), ink2("M15.4 16.2V21.4 M14 17.2L15.4 16", RED, 1.7)] },
    superscript: { layers: [ink("M3.5 8L9.5 17.5 M9.5 8L3.5 17.5", 1.7), ink2("M15.4 8.4V3.2 M14 4.2L15.4 3.2", RED, 1.7)] },
    "text-color": { layers: [ink("M6.1 17.2L11 5H13L17.9 17.2 M8 13.2H16", 1.7), fill("M0 19H24V24.3H0Z", RED)] },
    highlighter: { layers: [ink("M3.4 17L6.3 5H8L10.9 17 M4.7 12.9H9.6", 1.4), shape("M12.3 13.2L17.4 6.6L20.9 9.4L15.8 16Z", PAL, GREEN_L, 1.5), fill("M12.3 13.2L15.8 16L13 18.2L10.5 15.4Z", ORANGE), fill("M0 19H24V24.3H0Z", YELLOW)] },
    "footnote-insert": { layers: [ink("M4 5H9L7 18H2Z M5.2 9.5H7 M4.6 12.5H6.4", 1.4), ink2("M8.5 5L11 5", MUTED, 1.2), ink2("M11 20V14H14V20 M11 14H10", BLUE, 1.3), fill(circle(16.5, 16.5, 1.4), RED), ink2("M19 8V13", RED, 1.4)] },
    "endnote-insert": { layers: [ink("M4.5 3.5H17L20 6.5V20.5H4.5Z", 1.5), ink2("M7 8H16 M7 11H16", MUTED, 1.2), ink("M8 17V13L6.8 14", 1.2), ink2("M11 13H14V17 M10 13H14", BLUE, 1.2), ink2("M12.5 7.5V9.5", RED, 1.2)] },
    clipart: { layers: [ink("M4 5H10V11H4Z M14 5H20V11H14Z M4 13H10V19H4Z M14 13H20V19H14Z", 1.2), shape("M4.8 9.8L6.5 7.6L8 9.2L9.6 8L9.6 10.2H4.8Z", GREEN, GREEN, 0.8), fill(circle(17, 8, 2.4), YELLOW), shape("M14.8 16.5H19.2V18.1H14.8Z", BLUE, BLUE_L, 0.9), shape("M5.2 14.6H8.8V17.6H5.2Z", ORANGE, ORANGE, 0.9)] },
    // Pen tab drawing tools (reference pictogram shapes, clean-room redraws).
    "pen-highlighter": { layers: [shape("M4.5 18.5L15.5 7.5L18.5 10.5L7.5 21.5Z", PAL, MUTED, 1.4), fill("M15.5 7.5L18.5 4.5L21.5 7.5L18.5 10.5Z", GREEN_L), fill("M4.5 18.5L7.5 21.5L10.5 18.5L7.5 15.5Z", "#7bd389"), fill("M18 2.2H19V3.6H20.4V4.6H19V6H18V4.6H16.6V3.6H18Z", YELLOW)] },
    "pen-felt": { layers: [shape("M7 4.5L16 14.5L12.5 18H8L4.5 14.5Z", PAL, INK, 1.5), shape("M4.5 14.5L8 18L5.5 21H2V17Z", MUTED, INK, 1.4), shape("M7 6L9 4L15 10L13 12Z", PAL, MUTED, 1.1), fill("M16.5 2.5H19V5H16.5Z", BLUE)] },
    "pen-ball": { layers: [shape("M6 4.5H18V16.5L12 21.5L6 16.5Z", PAL, INK, 1.5), fill("M9 5.5H15V8H9Z", BLUE_L), shape("M12 17.5L10.5 21.5H13.5Z", MUTED, INK, 1.1), ink2("M8 11H16", MUTED, 1.2)] },
    "pen-eraser": { layers: [shape("M4 15.5L13 6.5L20 13.5L12.5 21H8Z", ORANGE, ORANGE, 1.4), fill("M6.5 17L11.5 12L15 15.5L11 19.5H9Z", PAL), ink2("M13 6.5L20 13.5", RED, 1.6), fill("M13.5 4.5H20V7H13.5Z", ORANGE)] },
    "pen-clear": { layers: [shape("M4 4.5H15L19.5 9V19.5H4Z", "#c9c9cb", "none"), ink2("M7.2 15.6V9.2 M7.2 11.8C9.6 10.2 10.4 12.2 9.2 13.2C8.2 14 6.8 13.6 6.2 12.8", PAL, 1.5), ink2("M11.4 8V15.6 M11.4 11.6C14.2 9.8 15 12.6 13.8 14C12.8 15.2 11.2 14.6 10.6 13.6", PAL, 1.5), shape("M15.6 14.6L20.4 19.4L17.4 22L12.6 17.2Z", PAL, RED, 1.6), fill("M15.6 14.6L17.2 16.2L14.6 18.8L13 17.2Z", RED)] },
    "pen-color": { layers: [shape("M3.5 12A8.5 8.5 0 1 1 20.5 12C20.5 15 18 16 15.8 16H14.2C13 16 12.4 16.8 12.8 17.8C13.3 19.2 12.4 20.5 10.8 20.5A7.3 7.3 0 0 1 3.5 12Z", PAL, INK, 1.4), fill(circle(8, 10, 1.6), RED), fill(circle(11.5, 7.2, 1.6), YELLOW), fill(circle(15.5, 9.2, 1.6), BLUE), fill(circle(16.2, 13.2, 1.4), GREEN_L), fill("M18.5 1.8H19.4V3.2H20.8V4.2H19.4V5.6H18.5V4.2H17.1V3.2H18.5Z", YELLOW)] },
    "pen-width": { layers: [ink2("M4 6H20", MUTED, 1.2), ink2("M4 10H20", MUTED, 1.8), ink2("M4 14H20", INK, 2.4), ink2("M4 18.5H20", INK, 3), fill("M18.8 3.2H20.5V4.2H18.8Z", YELLOW), fill("M20.5 1.8H18.8V0.8H20.5Z", ORANGE)] },
    "pen-ink-show": { layers: [shape("M7 10H16V20.5H7Z", NAVY, BLUE_L, 1.4), fill("M9 12H14V18.5H9Z", BLUE), shape("M6 9.5H17V11H6Z", BLUE_L, BLUE, 1.1), ink2("M16 4.5C18 4.5 19.5 6 19.5 8.5", BLUE_L, 1.4), ink2("M17.5 3C20 3 21 5 21 8", MUTED, 1.2)] },
    "pen-lasso": PEN_LASSO_ICON,
    // Review tab pictograms.
    "word-count": { layers: [fill("M2.00008 5.75C2.00008 5.33579 2.33587 5 2.75008 5H21.2501C21.6643 5 22.0001 5.33579 22.0001 5.75C22.0001 6.16421 21.6643 6.5 21.2501 6.5H2.75008C2.33587 6.5 2.00008 6.16421 2.00008 5.75Z M2.00008 12.25C2.00008 11.8358 2.33587 11.5 2.75008 11.5H21.2501C21.6643 11.5 22.0001 11.8358 22.0001 12.25C22.0001 12.6642 21.6643 13 21.2501 13H2.75008C2.33587 13 2.00008 12.6642 2.00008 12.25Z M19.0001 18.75C19.0001 18.3358 19.3359 18 19.7501 18H21.2501C21.6643 18 22.0001 18.3358 22.0001 18.75C22.0001 19.1642 21.6643 19.5 21.2501 19.5H19.7501C19.3359 19.5 19.0001 19.1642 19.0001 18.75Z M2.4161 18.7377C2.62675 18.5972 2.83063 18.4376 3.02344 18.2633V22.25C3.02344 22.6642 3.35922 23 3.77344 23C4.18765 23 4.52344 22.6642 4.52344 22.25V15.75C4.52344 15.356 4.21966 15.033 3.83356 15.0024C3.46481 14.9719 3.12137 15.2183 3.04013 15.5897C2.91354 16.1684 2.34841 16.98 1.58405 17.4896C1.23941 17.7194 1.14628 18.185 1.37604 18.5297C1.60581 18.8743 2.07146 18.9674 2.4161 18.7377Z M8 17.5227C8 16.995 8.44352 16.5 8.98577 16.5C9.39293 16.5 9.7207 16.6909 9.87916 16.9345C10.015 17.1434 10.0966 17.4998 9.78558 18.0292C9.63607 18.2837 9.41005 18.5114 9.10403 18.7531C8.95157 18.8735 8.78845 18.9904 8.61108 19.1158L8.53729 19.1679C8.38506 19.2753 8.2221 19.3902 8.06469 19.5087C7.32108 20.0683 6.5 20.8536 6.5 22.25C6.5 22.6642 6.83579 23 7.25 23L7.25818 23L7.26636 23H10.7006C11.1148 23 11.4506 22.6642 11.4506 22.25C11.4506 21.8358 11.1148 21.5 10.7006 21.5H8.18765C8.34843 21.2182 8.61059 20.9752 8.96663 20.7072C9.1041 20.6038 9.24601 20.5036 9.39926 20.3955L9.47685 20.3407C9.65545 20.2145 9.84717 20.0775 10.0337 19.9302C10.4057 19.6364 10.7945 19.2731 11.0789 18.789C11.6358 17.8411 11.6253 16.868 11.1365 16.1166C10.6704 15.4 9.84098 15 8.98577 15C7.50821 15 6.5 16.2777 6.5 17.5227C6.5 17.9369 6.83579 18.2727 7.25 18.2727C7.66421 18.2727 8 17.9369 8 17.5227Z M14.4711 17.1377C14.5032 17.0255 14.5795 16.8666 14.722 16.7409C14.8504 16.6276 15.0775 16.5 15.5 16.5C16.2612 16.5 16.5 17.0002 16.5 17.2273C16.5 17.4724 16.4476 17.7178 16.3102 17.8907C16.1989 18.0308 15.9315 18.25 15.2083 18.25C14.7941 18.25 14.4583 18.5858 14.4583 19C14.4583 19.4142 14.7941 19.75 15.2083 19.75C15.4818 19.75 15.8597 19.7864 16.1427 19.9191C16.2745 19.9809 16.3571 20.0505 16.4071 20.1207C16.4519 20.1837 16.5 20.287 16.5 20.4773C16.5 20.965 16.3477 21.1807 16.2193 21.2891C16.0682 21.4167 15.8239 21.5 15.5 21.5C15.138 21.5 14.9331 21.4374 14.8074 21.3578C14.6961 21.2873 14.5677 21.1538 14.4624 20.8338C14.3329 20.4403 13.909 20.2263 13.5155 20.3558C13.1221 20.4852 12.9081 20.9092 13.0375 21.3026C13.2239 21.8689 13.533 22.3263 14.005 22.6252C14.4627 22.9149 14.9869 23 15.5 23C16.051 23 16.6817 22.8618 17.1869 22.4353C17.7147 21.9898 18 21.3191 18 20.4773C18 20.0027 17.8701 19.5891 17.6288 19.2504C17.5501 19.14 17.4631 19.0423 17.3708 18.9559C17.4104 18.9135 17.4483 18.8695 17.4844 18.8241C17.9223 18.2731 18 17.6321 18 17.2273C18 16.1543 17.072 15 15.5 15C14.7345 15 14.1485 15.2466 13.7298 15.616C13.3252 15.9728 13.1205 16.4048 13.0288 16.7259C12.9151 17.1242 13.1457 17.5393 13.544 17.653C13.9423 17.7667 14.3574 17.536 14.4711 17.1377Z", INK)] },
    "spell-check": { layers: [fill("M20.5279 3.27165C21.1442 3.57383 21.6271 4.14434 21.9557 5.05569C22.0962 5.44535 21.8942 5.87512 21.5045 6.01561C21.1148 6.15609 20.6851 5.95409 20.5446 5.56443C20.3107 4.91578 20.0466 4.70629 19.8675 4.61847C19.6488 4.51125 19.4002 4.50006 19.0002 4.50006C18.6221 4.50006 18.3774 4.61968 18.1977 4.77937C18.0026 4.95282 17.8484 5.20768 17.7337 5.51341C17.6202 5.81603 17.5602 6.12935 17.5296 6.37435C17.5145 6.49491 17.5071 6.59424 17.5035 6.66129C17.5017 6.69471 17.5009 6.7198 17.5005 6.73513L17.5002 6.75055C17.5002 7.27539 17.5078 7.94757 17.7296 8.51302C17.8352 8.78215 17.9803 9.00016 18.1762 9.16149C18.3679 9.31935 18.6485 9.45637 19.083 9.50465C19.4348 9.54374 20.2115 9.48341 20.567 8.69845C20.7378 8.32112 21.1822 8.15376 21.5596 8.32463C21.9369 8.4955 22.1043 8.9399 21.9334 9.31723C21.1638 11.0167 19.474 11.0573 18.9173 10.9955C18.2269 10.9188 17.6637 10.6826 17.2226 10.3194C16.7858 9.95965 16.5089 9.5086 16.3333 9.06085C15.9997 8.21074 16 7.28008 16.0002 6.78147L16.0002 6.7488L16.0002 6.74728L16.0002 6.7434L16.0003 6.73236L16.001 6.69761C16.0017 6.669 16.0031 6.62963 16.0057 6.58101C16.0109 6.48401 16.0211 6.34896 16.0412 6.18827C16.0809 5.87077 16.1615 5.43409 16.3292 4.98671C16.4959 4.54244 16.7635 4.0473 17.2012 3.65825C17.6544 3.25544 18.2534 3.00006 19.0002 3.00006L19.0394 3.00003C19.3986 2.99964 19.9718 2.99901 20.5279 3.27165Z M5.27696 3.00014C5.59056 3.00458 5.86827 3.20368 5.97315 3.49925L8.2796 9.99925C8.41812 10.3896 8.21396 10.8184 7.82359 10.9569C7.43322 11.0954 7.00448 10.8912 6.86596 10.5009L6.52799 9.5484L3.82604 9.5484L3.44963 10.5208C3.3001 10.9071 2.86574 11.099 2.47946 10.9495C2.09317 10.8 1.90125 10.3656 2.05078 9.97931L4.5669 3.47931C4.68012 3.18684 4.96337 2.99569 5.27696 3.00014Z M5.23575 5.90665L4.40669 8.0484L5.99573 8.0484L5.23575 5.90665Z", INK), fill("M9.28057 16.2197L11.1998 18.139L15.6741 12.7699C15.9393 12.4517 16.4122 12.4087 16.7304 12.6739C17.0486 12.939 17.0916 13.4119 16.8264 13.7302L11.8264 19.7302C11.5441 20.069 11.0318 20.0922 10.7199 19.7803L8.21991 17.2803C7.92702 16.9875 7.92702 16.5126 8.21991 16.2197C8.51281 15.9268 8.98768 15.9268 9.28057 16.2197Z", GREEN), fill("M14.5752 5.37512C14.5752 5.94897 14.4288 6.40853 14.1918 6.76392C14.3671 6.90157 14.53 7.07601 14.6637 7.29557C14.8876 7.66326 15.0002 8.10902 15.0002 8.62512C15.0002 9.1197 14.8815 9.54859 14.6586 9.90417C14.4375 10.2569 14.1399 10.4961 13.8437 10.6553C13.2728 10.9623 12.6576 11.0001 12.3752 11.0001H9.7502C9.33599 11.0001 9.0002 10.6643 9.0002 10.2501V3.75006C9.0002 3.33585 9.33599 3.00006 9.7502 3.00006L9.75892 3.00011H12.1627L12.1825 3.00009C12.3977 2.99973 12.979 2.99876 13.5155 3.29845C13.8092 3.46249 14.0862 3.71329 14.2838 4.07932C14.4787 4.44031 14.5752 4.87351 14.5752 5.37512Z M12.1627 4.50011H10.5002V6.25011H12.1627C12.3133 6.25011 12.5679 6.22052 12.7609 6.10346C12.8466 6.05147 12.9164 5.98481 12.9683 5.89143C13.0206 5.79741 13.0752 5.63935 13.0752 5.37512C13.0752 5.06422 13.0158 4.88805 12.9639 4.792C12.9148 4.701 12.8541 4.64711 12.7841 4.60802C12.6107 4.5112 12.3812 4.50011 12.1627 4.50011Z M12.3752 9.50011C12.5616 9.50011 12.8839 9.4683 13.1333 9.33419C13.2472 9.27293 13.3305 9.19865 13.3877 9.10745C13.4431 9.01906 13.5002 8.8734 13.5002 8.62512C13.5002 8.32871 13.437 8.1651 13.3826 8.07575C13.3291 7.98789 13.2556 7.92483 13.1556 7.87533C12.9223 7.75979 12.6218 7.75011 12.3752 7.75011H10.5002V9.50011H12.3752Z", INK)] },
    translate: { layers: [fill("M3.38512 5.99684C3.95773 5.68087 5.72117 4.87812 7.96084 5.52973L7.96246 5.5302C9.19434 5.89161 9.86774 6.64077 10.1986 7.46992C10.4993 8.22357 10.4988 9.00607 10.4985 9.46019L10.4985 15.2499C10.4985 15.6641 10.1627 15.9999 9.7485 15.9999C9.33429 15.9999 8.9985 15.6641 8.9985 15.2499V14.9493C8.87408 15.0233 8.74209 15.098 8.60343 15.1716C7.65146 15.6771 6.2756 16.1903 4.84609 15.933C3.26232 15.648 2.27037 14.3381 2.04591 12.9814C1.81748 11.6007 2.36169 10.0442 3.94794 9.2844C5.38792 8.59465 6.93793 8.656 8.07049 8.85729C8.41199 8.91798 8.72336 8.99277 8.99259 9.06798C8.97952 8.71671 8.93783 8.35777 8.80538 8.02581C8.63905 7.60895 8.31403 7.19678 7.54098 6.96977C5.84606 6.47698 4.51469 7.08675 4.10982 7.31016C3.74715 7.51028 3.29093 7.37851 3.09081 7.01585C2.89069 6.65319 3.02245 6.19696 3.38512 5.99684Z M7.80802 10.3341C6.82165 10.1588 5.63338 10.1403 4.59594 10.6372C3.70477 11.0641 3.3884 11.9061 3.52579 12.7366C3.66714 13.5909 4.26739 14.3048 5.11177 14.4567C6.0502 14.6256 7.05912 14.2933 7.89995 13.8468C8.3091 13.6295 8.6526 13.399 8.89337 13.2228C8.93112 13.1952 8.96621 13.169 8.9985 13.1445V10.6384C8.70564 10.54 8.29139 10.4201 7.80802 10.3341Z", INK), fill("M16.4851 7.03816C16.8782 7.16867 17.0911 7.59315 16.9606 7.98627C16.8712 8.25548 16.7758 8.59615 16.6897 8.92595C17.638 8.83768 18.5598 8.70023 19.3278 8.5198C19.731 8.42507 20.1347 8.67517 20.2294 9.0784C20.3242 9.48164 20.0741 9.88532 19.6708 9.98005C18.6981 10.2085 17.519 10.3717 16.3347 10.4611C16.2253 11.0074 16.1409 11.5056 16.0776 11.9612C16.6648 11.7941 17.2249 11.7192 17.7498 11.7233C17.7638 11.3214 18.0941 10.9999 18.4994 10.9999C18.9136 10.9999 19.2494 11.3357 19.2494 11.7499C19.2494 11.8244 19.2485 11.8983 19.2466 11.9718C20.4505 12.3851 21.3377 13.2795 21.7509 14.3954C22.1153 15.3793 22.091 16.5028 21.5972 17.5227C21.101 18.5477 20.1568 19.4168 18.7703 19.95C18.3837 20.0986 17.9497 19.9057 17.8011 19.5191C17.6524 19.1325 17.8453 18.6986 18.2319 18.5499C19.3147 18.1336 19.9396 17.5044 20.2472 16.8691C20.5572 16.2287 20.5716 15.53 20.3443 14.9164C20.1355 14.3526 19.704 13.8292 19.0663 13.5171C18.6958 15.2554 17.8044 16.6281 16.7811 17.5638C16.8378 17.6964 16.8948 17.8361 16.9514 17.9877C17.0963 18.3758 16.8991 18.8078 16.511 18.9526C16.123 19.0975 15.691 18.9003 15.5461 18.5122C15.5404 18.4969 15.5345 18.4814 15.5284 18.4658C15.1137 18.6917 14.6937 18.8529 14.2882 18.94C13.5672 19.0948 12.7306 19.0388 12.1588 18.4545C11.293 17.5681 11.3404 16.1773 11.9536 15.0116C12.431 14.1039 13.2772 13.2417 14.4921 12.5993C14.5511 11.9846 14.6486 11.3011 14.7923 10.5354C14.1383 10.5486 13.5112 10.5367 12.9481 10.4982C12.5349 10.4699 12.2228 10.112 12.251 9.69875C12.2793 9.2855 12.6372 8.97341 13.0505 9.00167C13.6717 9.04416 14.3812 9.05131 15.1174 9.02611C15.233 8.55361 15.3891 7.95914 15.537 7.51365C15.6675 7.12053 16.092 6.90765 16.4851 7.03816Z M14.427 14.4102C13.881 14.8235 13.5074 15.2797 13.2811 15.7099C12.8375 16.5533 12.9922 17.1609 13.231 17.4054C13.2861 17.4617 13.4885 17.5775 13.9734 17.4734C14.3185 17.3993 14.6448 17.2708 14.95 17.0996C14.7998 16.7011 14.6582 16.2459 14.5639 15.7273C14.4926 15.3354 14.4442 14.9012 14.427 14.4102Z M16.1816 16.0705C16.8948 15.2445 17.3862 14.1891 17.5952 13.2224C17.1917 13.235 16.7484 13.313 16.2668 13.4719C16.1504 13.5104 16.0374 13.5507 15.9279 13.5928C15.8999 14.367 15.9506 14.9693 16.0397 15.4589C16.081 15.686 16.1288 15.8869 16.1816 16.0705Z", BLUE)] },
    "revision-prev": { layers: [fill("M18.5 20C18.5 20.275 18.276 20.5 18 20.5H12.2678C11.9806 21.051 11.6168 21.5557 11.1904 22H18C19.104 22 20 21.104 20 20V9.828C20 9.298 19.789 8.789 19.414 8.414L13.585 2.586C13.2194 2.22035 12.6865 2 12.172 2H6C4.896 2 4 2.896 4 4V11.4982C4.47417 11.3004 4.97679 11.1572 5.5 11.0764V4C5.5 3.725 5.724 3.5 6 3.5H12V8C12 9.104 12.896 10 14 10H18.5V20Z M13.5 4.621L17.378 8.5H14C13.724 8.5 13.5 8.275 13.5 8V4.621Z", INK), fill("M12 17.5C12 20.5376 9.53757 23 6.5 23C3.46243 23 1 20.5376 1 17.5C1 14.4624 3.46243 12 6.5 12C9.53757 12 12 14.4624 12 17.5Z", BLUE), fill("M9.5 18C9.77614 18 10 17.7761 10 17.5C10 17.2239 9.77614 17 9.5 17H4.70711L6.35355 15.3536C6.54882 15.1583 6.54882 14.8417 6.35355 14.6464C6.15829 14.4512 5.84171 14.4512 5.64645 14.6464L3.14645 17.1464C2.95118 17.3417 2.95118 17.6583 3.14645 17.8536L5.64645 20.3536C5.84171 20.5488 6.15829 20.5488 6.35355 20.3536C6.54882 20.1583 6.54882 19.8417 6.35355 19.6464L4.70711 18H9.5Z", PAL)] },
    "revision-next": { layers: [fill("M18.5 20C18.5 20.275 18.276 20.5 18 20.5H12.2678C11.9806 21.051 11.6168 21.5557 11.1904 22H18C19.104 22 20 21.104 20 20V9.828C20 9.298 19.789 8.789 19.414 8.414L13.585 2.586C13.2194 2.22035 12.6865 2 12.172 2H6C4.896 2 4 2.896 4 4V11.4982C4.47417 11.3004 4.97679 11.1572 5.5 11.0764V4C5.5 3.725 5.724 3.5 6 3.5H12V8C12 9.104 12.896 10 14 10H18.5V20Z M13.5 4.621L17.378 8.5H14C13.724 8.5 13.5 8.275 13.5 8V4.621Z", INK), fill("M12 17.5C12 20.5376 9.53757 23 6.5 23C3.46243 23 1 20.5376 1 17.5C1 14.4624 3.46243 12 6.5 12C9.53757 12 12 14.4624 12 17.5Z", BLUE), fill("M3.5 17C3.22386 17 3 17.2239 3 17.5C3 17.7761 3.22386 18 3.5 18H8.29289L6.64645 19.6464C6.45118 19.8417 6.45118 20.1583 6.64645 20.3536C6.84171 20.5488 7.15829 20.5488 7.35355 20.3536L9.85355 17.8536C10.0488 17.6583 10.0488 17.3417 9.85355 17.1464L7.35355 14.6464C7.15829 14.4512 6.84171 14.4512 6.64645 14.6464C6.45118 14.8417 6.45119 15.1583 6.64645 15.3536L8.29289 17H3.5Z", PAL)] },
    "comment-prev": { layers: [fill("M17.5 12C14.4624 12 12 9.53757 12 6.5C12 3.46243 14.4624 1 17.5 1C20.5376 1 23 3.46243 23 6.5C23 9.53757 20.5376 12 17.5 12Z", BLUE), fill("M20.5 7C20.7761 7 21 6.77614 21 6.5C21 6.22386 20.7761 6 20.5 6H15.7071L17.3536 4.35355C17.5488 4.15829 17.5488 3.84171 17.3536 3.64645C17.1583 3.45118 16.8417 3.45118 16.6464 3.64645L14.1464 6.14645C13.9512 6.34171 13.9512 6.65829 14.1464 6.85355L16.6464 9.35355C16.8417 9.54882 17.1583 9.54882 17.3536 9.35355C17.5488 9.15829 17.5488 8.84171 17.3536 8.64645L15.7071 7H20.5Z", PAL), fill(COMMENT_BUBBLE, ORANGE)] },
    "comment-next": { layers: [fill("M17.5 1C20.5376 1 23 3.46243 23 6.5C23 9.53757 20.5376 12 17.5 12C14.4624 12 12 9.53757 12 6.5C12 3.46243 14.4624 1 17.5 1Z", BLUE), fill("M14.5 6C14.2239 6 14 6.22386 14 6.5C14 6.77614 14.2239 7 14.5 7L19.2929 7L17.6464 8.64645C17.4512 8.84171 17.4512 9.15829 17.6464 9.35355C17.8417 9.54882 18.1583 9.54882 18.3536 9.35355L20.8536 6.85355C21.0488 6.65829 21.0488 6.34171 20.8536 6.14645L18.3536 3.64645C18.1583 3.45118 17.8417 3.45118 17.6464 3.64645C17.4512 3.84171 17.4512 4.15829 17.6464 4.35355L19.2929 6L14.5 6Z", PAL), fill(COMMENT_BUBBLE, ORANGE)] },
    "revision-track": { layers: [fill("M6.25 3.5C5.83579 3.5 5.5 3.83579 5.5 4.25V19.75C5.5 20.1642 5.83579 20.5 6.25 20.5H10.0293C9.92216 21.0483 10.0375 21.5732 10.3007 22H6.25C5.00736 22 4 20.9926 4 19.75V4.25C4 3.00736 5.00736 2 6.25 2H12.3358C12.7999 2 13.245 2.18437 13.5732 2.51256L19.4874 8.42678C19.8156 8.75497 20 9.20009 20 9.66421V10H14C12.8954 10 12 9.10457 12 8V3.5H6.25Z M13.5 4.56066V8C13.5 8.27614 13.7239 8.5 14 8.5H17.4393L13.5 4.56066Z", INK), fill("M19.7133 11H19.7154C20.3 11.0003 20.8845 11.2234 21.3305 11.6695C22.2231 12.5621 22.2231 14.0093 21.3305 14.9019L15.4281 20.8043C15.084 21.1485 14.6528 21.3926 14.1806 21.5106L12.3499 21.9683C11.5538 22.1674 10.8326 21.4462 11.0317 20.6501L11.4894 18.8194C11.6074 18.3472 11.8515 17.916 12.1957 17.5719L18.0981 11.6695C18.5441 11.2234 19.1287 11.0003 19.7133 11Z", ORANGE)] },
    "revision-show": { layers: [fill("M8.75 11.5C8.33579 11.5 8 11.8358 8 12.25C8 12.6642 8.33579 13 8.75 13H15.25C15.6642 13 16 12.6642 16 12.25C16 11.8358 15.6642 11.5 15.25 11.5H8.75Z", RED), fill("M8.75 14.25C8.33579 14.25 8 14.5858 8 15C8 15.4142 8.33579 15.75 8.75 15.75H15.25C15.6642 15.75 16 15.4142 16 15C16 14.5858 15.6642 14.25 15.25 14.25H8.75Z", MUTED), fill("M8.75 17C8.33579 17 8 17.3358 8 17.75C8 18.1642 8.33579 18.5 8.75 18.5H15.25C15.6642 18.5 16 18.1642 16 17.75C16 17.3358 15.6642 17 15.25 17H8.75Z", RED), fill("M13.585 2.586L19.414 8.414C19.789 8.789 20 9.298 20 9.828V20C20 21.104 19.104 22 18 22H6C4.896 22 4 21.104 4 20V4C4 2.896 4.896 2 6 2H12.172C12.6865 2 13.2194 2.22035 13.585 2.586Z M18 20.5C18.276 20.5 18.5 20.275 18.5 20V10H14C12.896 10 12 9.104 12 8V3.5H6C5.724 3.5 5.5 3.725 5.5 4V20C5.5 20.275 5.724 20.5 6 20.5H18Z M17.378 8.5L13.5 4.621V8C13.5 8.275 13.724 8.5 14 8.5H17.378Z", INK)] },
    // DOC view tab pictograms (reference shapes and blue/green/orange accents).
    "doc-view-print": { layers: [shape("M5 2.5H15.5L18.5 5.5V18.5H5Z", PAL, INK, 1.5), ink("M15.5 2.5V5.5H18.5", 1.2), fill("M7 12H17V19H7Z", BLUE), fill("M8.4 8.3H14.4V11.2H8.4Z", PAL), ink2("M9.3 13.8H14.7 M9.3 16H13", "#ffffff", 1)] },
    "doc-reflow": { layers: [shape("M6 3H15.5L18.5 6V21H6Z", PAL, INK, 1.5), ink("M15.5 3V6H18.5", 1.2), ink2("M8.5 8.2H15.8 M8.5 15.8H15.8", BLUE, 1.5), ink2("M15 9.8L9.2 14.2 M9.8 12.2L9.2 14.2L11 15", BLUE, 1.4)] },
    "doc-hide-margins": { layers: [shape("M6 3H15.5L18.5 6V21H6Z", PAL, INK, 1.5), ink("M15.5 3V6H18.5", 1.2), ink2("M8.5 8.5H15.8 M8.5 11.5H15.8 M8.5 14.5H15.8 M8.5 17.5H13.5", BLUE, 1.4), ink2("M19 9V18 M17.3 10.7L19 9L20.7 10.7 M17.3 16.3L19 18L20.7 16.3", BLUE_L, 1.2)] },
    "doc-reading": { layers: [shape("M3 6C3 5.2 3.7 4.5 4.5 4.5H9A3 3 0 0 1 12 7.5V19.5A2 2 0 0 0 10 17.5H4.5A1.5 1.5 0 0 1 3 16Z", PAL, INK, 1.5), shape("M21 6C21 5.2 20.3 4.5 19.5 4.5H15A3 3 0 0 0 12 7.5V19.5A2 2 0 0 1 14 17.5H19.5A1.5 1.5 0 0 0 21 16Z", PAL, INK, 1.5), ink2("M6 8.5H9 M6 11.5H9", BLUE, 1.3), ink2("M15 8.5H18 M15 11.5H18", BLUE, 1.3), fill(circle(17.5, 14.8, 1.1), BLUE)] },
    "doc-present": { layers: [shape("M3.5 4.5H20.5V16H3.5Z", PAL, INK, 1.5), ink("M12 16V19.5 M8 19.5H16", 1.4), ink2("M6.5 7.5H17.5 M6.5 10H17.5 M6.5 12.5H14", BLUE, 1.4)] },
    "doc-zoom": { layers: [ink(circle(10.5, 10.5, 6.5), 1.6), ink("M15.5 15.5L21 21", 1.6)] },
    "doc-zoom-100": { layers: [fill("M3 5H21V19H3Z", BLUE), ink2("M6 9V15 M9.5 8.5C8 8.5 8 15.5 9.5 15.5C11 15.5 11 8.5 9.5 8.5Z", "#ffffff", 1.4), fill(circle(15, 11, 2), "#ffffff"), fill(circle(15, 11, 0.9), BLUE)] },
    "doc-fit-page": { layers: [shape("M5.5 3H16L19 6V21H5.5Z", PAL, INK, 1.5), ink("M16 3V6H19", 1.2), ink2("M8 9H16 M8 12H16 M8 15H13", BLUE, 1.4), ink2("M9 18.5H15 M10.5 17L9 18.5L10.5 20 M13.5 17L15 18.5L13.5 20", BLUE_L, 1.1)] },
    "doc-fit-two": { layers: [shape("M8 2.5H19V16H8Z", PAL, INK, 1.4), ink2("M11 6.5H16 M11 9.5H16", MUTED, 1.1), shape("M4 7.5H15V21H4Z", PAL, INK, 1.5), ink2("M7 11.5H12 M7 14.5H12 M7 17.5H10", BLUE, 1.2)] },
    "doc-fit-width": { layers: [shape("M6 3H15.5L18.5 6V21H6Z", PAL, INK, 1.5), ink("M15.5 3V6H18.5", 1.2), ink2("M4 12H19 M6.3 9.8L4 12L6.3 14.2 M16.7 9.8L19 12L16.7 14.2", BLUE, 1.5), ink2("M9 8.5H14 M9 15.5H14", MUTED, 1.1)] },
    "doc-ruler": { layers: [shape("M4.5 3.5H8.5V20.5H4.5Z", ORANGE, ORANGE, 1), shape("M4.5 3.5H19.5V6.5H4.5Z", ORANGE, ORANGE, 1), ink2("M6.5 6.5V8 M6.5 10V12 M6.5 13.5V15.5 M6.5 17V19", PAL, 1), shape("M9.5 8H19.5V20.5H9.5Z", PAL, MUTED, 1.2)] },
    "doc-grid": { layers: [shape("M5 3.5H15.5L18.5 6.5V20.5H5Z", PAL, INK, 1.5), fill("M8 9H9V10H8Z M11.5 9H12.5V10H11.5Z M15 9H16V10H15Z M8 12.5H9V13.5H8Z M11.5 12.5H12.5V13.5H11.5Z M15 12.5H16V13.5H15Z M8 16H9V17H8Z M11.5 16H12.5V17H11.5Z M15 16H16V17H15Z", MUTED), ink2("M5 6.5H8", MUTED, 1.1)] },
    "doc-comfort": { layers: [shape("M5 3.5H15.5L18.5 6.5V20.5H5Z", PAL, INK, 1.5), ink2("M7.5 8H15.5 M7.5 11H15.5", MUTED, 1.2), shape("M8 15.5C9.8 13.3 12.4 13.3 14.2 15.5C12.4 17.7 9.8 17.7 8 15.5Z", "#1e3a24", GREEN, 1.4), fill(circle(11.1, 15.5, 1.5), GREEN_L)] },
    // SLIDE home toolbar, shape gallery, slideshow/design tabs.
    shape: { layers: [ink("M4 5H11V12H4Z", 1.5), ink2(circle(15, 14.5, 4.5), BLUE, 1.5), ink2("M16.5 3.5L20.5 10H12.5Z", GREEN, 1.4)] },
    "text-box": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink("M7 7H13.5 M10.2 7V11.5", 1.4), ink2("M7 14H17 M7 16.8H17", BLUE, 1.4)] },
    image: { layers: [shape("M4.5 5H19.5V19H4.5Z", SKY, INK, 1.5), fill("M5.5 18L10 11.5L13.5 15L16 12.5L19 18Z", GREEN), ink("M4.5 5H19.5V19H4.5Z", 1.6), fill(circle(16, 8.5, 1.4), YELLOW)] },
    "chart-bar": { layers: [shape("M5 19V14H7.5V19Z", GREEN, GREEN, 1), shape("M9.5 19V8H12V19Z", NAVY, BLUE_L, 1.1), shape("M14 19V5H16.5V19Z", NAVY, BLUE_L, 1.1), ink("M4 19.5H20.5", 1.4)] },
    "transition-none": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5.5 6.5H18.5V17.5H5.5Z", SKY), fill(circle(15.5, 9, 1.4), YELLOW), fill("M5.5 16L10 11.5L13.5 15L16 12.5L18.5 16V17.5H5.5Z", GREEN), ink2("M4.5 19.5L19.5 4.5", RED, 1.8), fill("M6.8 7.2H8.3V8.6H6.8Z", PAL)] },
    "transition-cut": { layers: [shape("M4 5H11V19H4Z", BLUE, NAVY, 1.5), shape("M13 5H20V19H13Z", BLUE_L, NAVY, 1.5), ink2("M12 3.5V20.5", INK, 1.8), ink2("M5.5 16L8 12L10 15V17.5H5.5Z", GREEN, 1), ink2("M14.5 16L17 12L19 15V17.5H14.5Z", GREEN_L, 1)] },
    "transition-fade": { layers: [fill("M4.5 5.5H14.5V18.5H4.5Z", "#1d3f78"), ink2("M4.5 5.5H14.5V18.5H4.5Z", BLUE_L, 1.4), fill("M9.5 5.5H19.5V18.5H9.5Z", SKY), ink2("M9.5 5.5H19.5V18.5H9.5Z", BLUE_L, 1.4), fill(circle(15.5, 9.2, 1.3), YELLOW), fill("M10.2 16.5L13.5 12.5L16 15.5V17.8H10.2Z", GREEN), ink2("M12 12.2H12.1", PAL, 1.8)] },
    "transition-push": { layers: [shape("M3.5 5H20.5V19H3.5Z", BLUE, NAVY, 1.5), fill("M4.8 6.3H12V17.7H4.8Z", SKY), fill("M12.5 6.3H19.2V17.7H12.5Z", "#5d9be8"), ink2("M5 15.5L8 11.5L10.5 14.5V16.8H5Z", GREEN), ink2("M13 13H18.8 M16.3 10.5L18.8 13L16.3 15.5", PAL, 1.8), fill("M16.2 8.2H17.4V9.1H16.2Z", PAL)] },
    "transition-wipe": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5.3 6.3H10.2V17.7H5.3Z", SKY), fill("M10.2 6.3H18.7V17.7H10.2Z", "#16396e"), fill("M5.3 16L8 12.5L10.2 15.5V17.7H5.3Z", GREEN), ink2("M10.2 5V19", BLUE_L, 1.5), fill(circle(15.5, 9.5, 1.3), YELLOW)] },
    "transition-split": { layers: [shape("M3.5 5H20.5V19H3.5Z", BLUE, NAVY, 1.5), fill("M4.8 6.3H10.2V17.7H4.8Z", SKY), fill("M13.8 6.3H19.2V17.7H13.8Z", SKY), fill("M10.2 6.3H13.8V17.7H10.2Z", "#16396e"), ink2("M9.9 12H8.5 M7.2 10.8L8.6 12L7.2 13.2 M14.1 12H15.5 M16.8 10.8L15.4 12L16.8 13.2", PAL, 1.3), ink2("M6 15.5L7.6 13.5L9 15.2V16.8H6Z", GREEN, 0.9)] },
    "transition-uncover": { layers: [shape("M4 5H20V19H4Z", NAVY, NAVY, 1.5), fill("M5.3 6.3H18.7V17.7H5.3Z", SKY), ink2("M4 5L20 19", BLUE_L, 1.3), ink2("M5 17L11 11", BLUE_L, 1.2), fill("M12 8.5H16.5V13H12Z", PAL), fill("M13.8 10H14.6V11.5H13.8Z M13.1 10.7H15.3V11.3H13.1Z", GREEN)] },
    "transition-stripes": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5 6.3H7.2V17.7H5Z", PAL), fill("M7.8 6.3H10V17.7H7.8Z", SKY), fill("M10.6 6.3H12.8V17.7H10.6Z", PAL), fill("M13.4 6.3H15.6V17.7H13.4Z", SKY), fill("M16.2 6.3H18.4V17.7H16.2Z", PAL), fill("M7.8 15.5L9 13.6L10 15V16.5H7.8Z", GREEN)] },
    "transition-shape": { layers: [shape("M4 5H20V19H4Z", NAVY, NAVY, 1.5), fill("M5.5 6.5H18.5V17.5H5.5Z", "#1b417c"), fill(circle(12, 12, 4.6), SKY), fill("M7.5 16.5L10 13.5L12.2 15.8V17H7.5Z", GREEN), fill(circle(15.6, 9.3, 1.2), YELLOW)] },
    "transition-pull": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5.3 6.3H18.7V17.7H5.3Z", SKY), fill("M5.3 16L8.5 12L11.5 15.3V17.7H5.3Z", GREEN), ink2("M5.3 12H11.5 M9.2 9.7L11.5 12L9.2 14.3", PAL, 1.8), fill("M13.5 10.5L14.7 12.5H12.3Z", YELLOW)] },
    "transition-cover": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5.3 6.3H11V17.7H5.3Z", SKY), fill("M11 6.3H18.7V17.7H11Z", "#16396e"), fill("M5.3 16L7.8 12.8L10 15.5V17.7H5.3Z", GREEN), ink2("M14.8 12H8.4 M10.6 9.7L8.4 12L10.6 14.3", PAL, 1.8)] },
    "transition-blink": { layers: [shape("M4 5H20V19H4Z", BLUE, NAVY, 1.5), fill("M5.3 6.3H18.7V9.5H5.3Z", SKY), fill("M5.3 10.2H18.7V13.4H5.3Z", PAL), fill("M5.3 14.1H18.7V17.7H5.3Z", SKY), fill(circle(15.8, 15.9, 1.1), YELLOW), ink2("M8 12H16", BLUE, 1.1)] },
    "transition-fall": { layers: [shape("M4 5H20V19H4Z", NAVY, NAVY, 1.5), fill("M5.3 7.3H17.5V15.5H5.3Z", SKY), ink2("M5.3 7.3H17.5V15.5H5.3Z", BLUE_L, 1.2), fill("M6.3 14.4L9 11.5L11.5 14V15.5H6.3Z", GREEN), fill(circle(14.8, 9.6, 1.1), YELLOW), ink2("M17.8 5.5L21 8.7", ORANGE, 2), ink2("M12 16.5V18.8", ORANGE, 1.2)] },
    "transition-drape": { layers: [shape("M4 5H20V19H4Z", NAVY, NAVY, 1.5), fill("M5.3 6.3H10V17.7H5.3Z", SKY), fill("M10 6.3H14V17.7H10Z", "#5d9be8"), fill("M14 6.3H18.7V17.7H14Z", SKY), ink2("M10 6.3V17.7 M14 6.3V17.7", BLUE_L, 1.2), fill("M6.5 16L8 13.8L9.5 15.8V17.5H6.5Z", GREEN)] },
    "transition-curtain": { layers: [shape("M4 5H20V19H4Z", NAVY, NAVY, 1.5), fill("M5.3 6.3H10V12.5C8.5 14 6.5 14 5.3 13.2Z", SKY), fill("M10 6.3H14V11.8C12.8 13 11.2 13 10 11.8Z", "#5d9be8"), fill("M14 6.3H18.7V13.2C17.5 14 15.5 14 14 12.5Z", SKY), ink2("M5.3 6.3H18.7", ORANGE, 1.8), fill("M6 15.8H8V17.2H6Z", PAL), fill("M10.8 14.8H13.2V17.2H10.8Z", YELLOW), fill("M16 15.8H18V17.2H16Z", PAL)] },
    // Insert/reference/review ribbon pictograms.
    "new-page": { layers: [ink("M5.5 2.5H16L19 5.5V21.5H5.5Z", 1.6), ink("M16 2.5V5.5H19", 1.4)] },
    header: { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), fill("M6.6 3.6H17.4V6.8H6.6Z", NAVY), ink2("M6.6 3.6H17.4V6.8H6.6Z", BLUE_L, 1.1), ink2("M8.5 10.5H15.5 M8.5 13.5H15.5 M8.5 16.5H13", MUTED, 1.3)] },
    footer: { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), ink2("M8.5 7H15.5 M8.5 10H15.5 M8.5 13H13", MUTED, 1.3), fill("M6.6 17.2H17.4V20.4H6.6Z", NAVY), ink2("M6.6 17.2H17.4V20.4H6.6Z", BLUE_L, 1.1)] },
    footnote: { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), ink2("M8 6H16 M8 9H16 M8 12H14", MUTED, 1.2), ink2("M8 17H16", BLUE, 1.5)] },
    endnote: { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), ink2("M8 6H14 M8 9H16 M8 12H16", MUTED, 1.2), ink2("M8 17H16", BLUE, 1.5)] },
    hash: { layers: [ink("M5.5 2.5H16L19 5.5V21.5H5.5Z", 1.6), ink("M16 2.5V5.5H19", 1.3), ink2("M9.5 11L8.5 17 M14 11L13 17 M7.5 13H15.5 M7 15.5H15", BLUE, 1.4)] },
    bookmark: { layers: [ink("M4.5 3H19.5V20.5H4.5Z", 1.6), fill("M14 3H17.5V11L15.75 9.4L14 11Z", RED), ink("M8 8H11 M8 11H11 M8 14H11", MUTED, 1.2)] },
    watermark: { layers: [ink("M5 3H19V21H5Z", 1.6), ink2("M8 7.5L10 16L12 10L14 16L16 7.5", BLUE, 1.5)] },
    "drop-cap": { layers: [ink2("M4 6H8 M4 9H9 M4 12H8", MUTED, 1.3), ink2("M12 17L15.5 6L19 17 M13 14H18", BLUE, 1.5), ink("M11 19.5H20", 1.3)] },
    caption: { layers: [ink("M4.5 4H19.5V20H4.5Z", 1.6), shape("M7 10.5H12V14H7Z", SKY, GREEN_L, 1.1), ink2("M7 16.5H17 M7 18H14", INK, 1.2), ink2("M7 6.5H17", BLUE, 1.3)] },
    toc: { layers: [ink("M5 3H19V21H5Z", 1.6), ink2("M7.5 7H16.5 M7.5 10.5H16.5 M7.5 14H16.5 M7.5 17.5H13", BLUE, 1.4)] },
    "toc-update": { layers: [ink("M5 3H19V21H5Z", 1.6), ink2("M8 7H16 M8 10H16 M8 13H13", MUTED, 1.2), ink2("M15.5 17.5A2.6 2.6 0 1 1 13.5 15 M13 13.4L13.8 15.2L15.6 14.6", RED, 1.4)] },
    "new-note": { layers: [fill("M23 6.5C23 3.46243 20.5376 1 17.5 1C14.4624 1 12 3.46243 12 6.5C12 9.53757 14.4624 12 17.5 12C20.5376 12 23 9.53757 23 6.5Z", GREEN), fill("M18.0006 7.00001L18.0011 9.50352C18.0011 9.77966 17.7773 10.0035 17.5011 10.0035C17.225 10.0035 17.0011 9.77966 17.0011 9.50352L17.0006 7.00001H14.4956C14.2197 7.00001 13.9961 6.77615 13.9961 6.50001C13.9961 6.22387 14.2197 6.00001 14.4956 6.00001H17.0005L17 3.49927C17 3.22313 17.2239 2.99927 17.5 2.99927C17.7761 2.99927 18 3.22313 18 3.49927L18.0005 6.00001H20.4966C20.7725 6.00001 20.9961 6.22387 20.9961 6.50001C20.9961 6.77615 20.7725 7.00001 20.4966 7.00001H18.0006Z", PAL), fill(COMMENT_BUBBLE, ORANGE)] },
    "note-delete": { layers: [fill("M23 6.5C23 9.53757 20.5376 12 17.5 12C14.4624 12 12 9.53757 12 6.5C12 3.46243 14.4624 1 17.5 1C20.5376 1 23 3.46243 23 6.5Z", RED), fill("M15.8536 4.14645C15.6583 3.95118 15.3417 3.95118 15.1464 4.14645C14.9512 4.34171 14.9512 4.65829 15.1464 4.85355L16.7929 6.5L15.1464 8.14645C14.9512 8.34171 14.9512 8.65829 15.1464 8.85355C15.3417 9.04881 15.6583 9.04881 15.8536 8.85355L17.5 7.20711L19.1464 8.85355C19.3417 9.04881 19.6583 9.04881 19.8536 8.85355C20.0488 8.65829 20.0488 8.34171 19.8536 8.14645L18.2071 6.5L19.8536 4.85355C20.0488 4.65829 20.0488 4.34171 19.8536 4.14645C19.6583 3.95118 19.3417 3.95118 19.1464 4.14645L17.5 5.79289L15.8536 4.14645Z", PAL), fill(COMMENT_BUBBLE, ORANGE)] },
    "note-show": { layers: [fill("M5.00648 5.00686C5.08708 5.00231 5.16827 5 5.25 5H15.75C18.0972 5 20 6.90279 20 9.25V15.75C20 15.8317 19.9977 15.9129 19.9931 15.9934C20.899 15.4166 21.5 14.4035 21.5 13.25V9.25C21.5 6.07436 18.9256 3.5 15.75 3.5H7.74996C6.59644 3.5 5.58328 4.10095 5.00648 5.00686ZM5.25 6C3.45507 6 2 7.45507 2 9.25V15.75C2 17.4608 3.32189 18.8629 5 18.9905V20.752C5 21.7762 6.16433 22.3657 6.98989 21.7595L10.7475 19H15.75C17.5449 19 19 17.5449 19 15.75V9.25C19 7.45507 17.5449 6 15.75 6H5.25ZM3.5 9.25C3.5 8.2835 4.2835 7.5 5.25 7.5H15.75C16.7165 7.5 17.5 8.2835 17.5 9.25V15.75C17.5 16.7165 16.7165 17.5 15.75 17.5H10.2559L6.5 20.2582V17.5H5.25C4.2835 17.5 3.5 16.7165 3.5 15.75V9.25Z", ORANGE)] },
    accept: { layers: [fill("M18.5 20C18.5 20.275 18.276 20.5 18 20.5H12.2678C11.9806 21.051 11.6168 21.5557 11.1904 22H18C19.104 22 20 21.104 20 20V9.828C20 9.298 19.789 8.789 19.414 8.414L13.585 2.586C13.2194 2.22035 12.6865 2 12.172 2H6C4.896 2 4 2.896 4 4V11.4982C4.47417 11.3004 4.97679 11.1572 5.5 11.0764V4C5.5 3.725 5.724 3.5 6 3.5H12V8C12 9.104 12.896 10 14 10H18.5V20Z M13.5 4.621L17.378 8.5H14C13.724 8.5 13.5 8.275 13.5 8V4.621Z", INK), fill("M12 17.5C12 20.5376 9.53757 23 6.5 23C3.46243 23 1 20.5376 1 17.5C1 14.4624 3.46243 12 6.5 12C9.53757 12 12 14.4624 12 17.5Z", GREEN), fill("M9.85355 15.1464C9.65829 14.9512 9.34171 14.9512 9.14645 15.1464L5.5 18.7929L3.85355 17.1464C3.65829 16.9512 3.34171 16.9512 3.14645 17.1464C2.95118 17.3417 2.95118 17.6583 3.14645 17.8536L5.14645 19.8536C5.34171 20.0488 5.65829 20.0488 5.85355 19.8536L9.85355 15.8536C10.0488 15.6583 10.0488 15.3417 9.85355 15.1464Z", PAL)] },
    reject: { layers: [fill("M12.1289 2C12.7254 2.00001 13.2978 2.23654 13.7197 2.6582L16.5312 5.46875L19.3389 8.28125C19.76 8.70309 19.9971 9.27501 19.9971 9.87109V19.75C19.9971 20.9925 18.9896 21.9998 17.7471 22L11.1895 22.001C11.6159 21.5568 11.9803 21.0519 12.2676 20.501L17.7471 20.5C18.1611 20.4998 18.4971 20.1641 18.4971 19.75L18.4961 10.0029L14.25 10.0039C13.0592 10.0039 12.0842 9.07888 12.0049 7.9082L12 7.75391L11.999 3.5H6.25C5.83579 3.5 5.5 3.83579 5.5 4.25L5.49902 11.0762C4.97579 11.157 4.4732 11.3012 3.99902 11.499L4 4.25C4 3.00736 5.00736 2 6.25 2H12.1289Z M13.5 7.75391C13.5 8.13359 13.7824 8.44741 14.1484 8.49707L14.25 8.50391L17.4414 8.50293L13.499 4.55859L13.5 7.75391Z", INK), fill("M6.5 12C9.53757 12 12 14.4624 12 17.5C12 20.5376 9.53757 23 6.5 23C3.46243 23 1 20.5376 1 17.5C1 14.4624 3.46243 12 6.5 12Z", RED), fill("M8.85352 15.1465C8.65825 14.9512 8.34175 14.9512 8.14648 15.1465L6.5 16.793L4.85352 15.1465C4.65825 14.9512 4.34175 14.9512 4.14648 15.1465C3.95122 15.3417 3.95122 15.6583 4.14648 15.8535L5.79297 17.5L4.14648 19.1465C3.95122 19.3417 3.95122 19.6583 4.14648 19.8535C4.34175 20.0488 4.65825 20.0488 4.85352 19.8535L6.5 18.207L8.14648 19.8535C8.34175 20.0488 8.65825 20.0488 8.85352 19.8535C9.04878 19.6583 9.04878 19.3417 8.85352 19.1465L7.20703 17.5L8.85352 15.8535C9.04878 15.6583 9.04878 15.3417 8.85352 15.1465Z", PAL)] },
    // DOC/SHEET insert + sheet home/context command icons.
    "datetime": { layers: [ink("M4.5 5H18.5V20H4.5Z M4.5 9H18.5 M8 3V6 M15 3V6", 1.5), fill(circle(17, 15.5, 3.6), PAL), ink2(circle(17, 15.5, 3.4), BLUE, 1.4), ink2("M17 13.6V15.5L18.4 16.3", BLUE, 1.2)] },
    // SHEET no-source counterpart: kept as reference ribbon drawing.
    "layout-print-order": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 12H19.5 M12 4.5V19.5", 1.4), ink2("M7 8H10 M7 15.5H10 M14.5 8H17 M14.5 15.5H17", BLUE, 1.4)] },
    // SHEET no-source counterpart: kept as reference ribbon drawing.
    "sheet-hanja": {
      layers: [
        ink2("M4 5L5.5 6 M3.5 9.5L5 10.3 M4 16.8L6 14.8", MUTED, 1.4),
        ink2("M9 5H20 M11.3 3.8V8.2 M17.7 3.8V8.2 M9 8.2H20", MUTED, 1.3),
        ink2("M9.5 11.5H19.5 M10.5 15.5H19 M14.5 10.5V18.5 M9.5 20L12 16.2 M18.5 20L16.3 16.6", MUTED, 1.3),
      ],
    },
    // SHEET no-source counterpart: kept as reference ribbon drawing.
    "sheet-chart-surface": {
      layers: [
        fill("M3.5 17L8 8L12.5 11L16 7L20.5 10V18.5H3.5Z", SKY),
        fill("M3.5 18L8 13L12.5 15L16.5 11.5L20.5 13.5V18.5H3.5Z", BLUE),
        ink2("M3.5 17L8 8L12.5 11L16 7L20.5 10 M8 8V13 M12.5 11V15 M16 7V11.5 M3.5 18L8 13L12.5 15L16.5 11.5L20.5 13.5", PAL, 1.2),
        ink("M3.5 17L8 8L12.5 11L16 7L20.5 10V18.5H3.5Z", 1.3),
      ],
    },
    "sheet-note-new": { layers: [fill("M12 6.5C12 3.46243 9.53757 1 6.5 1C3.46243 1 1 3.46243 1 6.5C1 9.53757 3.46243 12 6.5 12C9.53757 12 12 9.53757 12 6.5Z", GREEN), fill("M7.00065 7.00001L7.00111 9.50352C7.00111 9.77966 6.77725 10.0035 6.50111 10.0035C6.22497 10.0035 6.00111 9.77966 6.00111 9.50352L6.00065 7.00001H3.49609C3.21995 7.00001 2.99609 6.77615 2.99609 6.50001C2.99609 6.22387 3.21995 6.00001 3.49609 6.00001H6.00046L6 3.49927C6 3.22313 6.22386 2.99927 6.5 2.99927C6.77614 2.99927 7 3.22313 7 3.49927L7.00046 6.00001H9.50301C9.77915 6.00001 10.003 6.22387 10.003 6.50001C10.003 6.77615 9.77915 7.00001 9.50301 7.00001H7.00065Z", PAL), fill("M17.75 4.5H12.6865C12.5142 3.96653 12.2747 3.46321 11.9782 3H17.75C19.5449 3 21 4.45507 21 6.25V13.1287C21 13.7254 20.7629 14.2977 20.341 14.7197L14.7197 20.341C14.2977 20.7629 13.7254 21 13.1287 21H6.25C4.45507 21 3 19.5449 3 17.75V11.9782C3.46321 12.2747 3.96653 12.5142 4.5 12.6865V17.75C4.5 18.7165 5.2835 19.5 6.25 19.5H13V16.25C13 14.517 14.3565 13.1008 16.0656 13.0051L16.25 13H19.5V6.25C19.5 5.2835 18.7165 4.5 17.75 4.5Z M18.439 14.5H16.25C15.3318 14.5 14.5788 15.2071 14.5058 16.1065L14.5 16.25V18.439L18.439 14.5Z", ORANGE)] },
    "sheet-note-delete": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M8.4 8.6L12.8 13 M12.8 8.6L8.4 13", RED, 1.7)] },
    "sheet-note-prev": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M13.2 11.4H7.4 M9.8 8.8L7.2 11.4L9.8 14", BLUE, 1.6)] },
    "sheet-note-next": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M6.8 11.4H12.6 M10 8.8L12.6 11.4L10 14", BLUE, 1.6)] },
    "sheet-note-show": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M5.9 11.2C7.2 9 9.2 7.9 10.8 7.9C12.4 7.9 14.4 9 15.7 11.2C14.4 13.4 12.4 14.5 10.8 14.5C9.2 14.5 7.2 13.4 5.9 11.2Z", BLUE, 1.5), fill(circle(10.8, 11.2, 1.5), BLUE)] },
    "sheet-note-all": { layers: [{ ...fill(NOTE_GLYPH, ORANGE), transform: "translate(6.9 1.2) scale(0.65)", opacity: 0.45 }, { ...fill(NOTE_GLYPH, ORANGE), transform: "translate(3.6 4.5) scale(0.65)", opacity: 0.7 }, { ...fill(NOTE_GLYPH, ORANGE), transform: "translate(0.3 7.8) scale(0.65)" }] },
    "sheet-protect": { layers: [fill("M3 6.25C3 4.45507 4.45507 3 6.25 3H17.75C19.5449 3 21 4.45507 21 6.25V11.5505C20.5901 11.1323 20.0762 10.8164 19.5 10.6449V10H15.5L15.5 12.1962C15.1826 12.723 15 13.3402 15 14V14.05C14.1943 14.2135 13.5294 14.7645 13.208 15.5H10V19.5H13V21H6.25C4.45507 21 3 19.5449 3 17.75V6.25ZM6.25 4.5C5.2835 4.5 4.5 5.2835 4.5 6.25V8.5H8.5V4.5H6.25ZM4.5 10V14H8.5L8.5 10H4.5ZM10 10L10 14H14L14 10H10ZM15.5 8.5H19.5V6.25C19.5 5.2835 18.7165 4.5 17.75 4.5H15.5V8.5ZM14 4.5H10V8.5H14V4.5ZM4.5 15.5V17.75C4.5 18.7165 5.2835 19.5 6.25 19.5H8.5V15.5H4.5Z", INK), fill("M16 15H15.5C14.6716 15 14 15.6716 14 16.5V21.5C14 22.3284 14.6716 23 15.5 23H21.5C22.3284 23 23 22.3284 23 21.5V16.5C23 15.6716 22.3284 15 21.5 15H21V14C21 12.6193 19.8807 11.5 18.5 11.5C17.1193 11.5 16 12.6193 16 14V15ZM17.5 14C17.5 13.4477 17.9477 13 18.5 13C19.0523 13 19.5 13.4477 19.5 14V15H17.5V14ZM19.5 19C19.5 19.5523 19.0523 20 18.5 20C17.9477 20 17.5 19.5523 17.5 19C17.5 18.4477 17.9477 18 18.5 18C19.0523 18 19.5 18.4477 19.5 19Z", BLUE)] },
    "sheet-workbook-protect": { layers: [fill("M4 4.25C4 3.00736 5.00736 2 6.25 2H10.6312C11.2279 2 11.8002 2.23705 12.2221 2.65901L16.841 7.27786C17.2629 7.69981 17.5 8.27211 17.5 8.86885V17.25C17.5 18.4926 16.4926 19.5 15.25 19.5H6.25C5.00736 19.5 4 18.4926 4 17.25V4.25ZM6.25 3.5C5.83579 3.5 5.5 3.83579 5.5 4.25V17.25C5.5 17.6642 5.83579 18 6.25 18H15.25C15.6642 18 16 17.6642 16 17.25V8.99753H12.7539C11.5113 8.99753 10.5039 7.99017 10.5039 6.74753V3.5H6.25ZM12.0039 4.56209V6.74753C12.0039 7.16174 12.3397 7.49753 12.7539 7.49753H14.9393L12.0039 4.56209Z", INK), fill("M6.62891 20.5C6.93778 21.3739 7.77121 22 8.75088 22H15.2509C17.8742 22 20.0009 19.8734 20.0009 17.25V11.3689C20.0009 10.7721 19.7638 10.1998 19.3419 9.77788L18.5009 8.93689V17.25C18.5009 19.0449 17.0458 20.5 15.2509 20.5H6.62891Z", INK), { ...fill(LOCK_GLYPH, BLUE), transform: "translate(9.8 9.8) scale(0.55)" }] },
    "sheet-range-allow": { layers: [fill("M3 6.24971C3 4.45495 4.45495 3 6.24971 3H17.7487C19.5435 3 20.9984 4.45495 20.9984 6.24971V11.0115C20.492 10.9678 19.9774 11.0412 19.4985 11.2317V9.99938H15.4989L15.4989 13.999H16.3539L13.999 16.3539V15.4989H9.99938V19.4985H11.5402C11.5333 19.5241 11.5266 19.5497 11.5202 19.5754L11.1644 20.9984H6.24971C4.45495 20.9984 3 19.5435 3 17.7487V6.24971ZM6.24971 4.49987C5.2833 4.49987 4.49987 5.2833 4.49987 6.24971V8.49952H8.49952V4.49987H6.24971ZM4.49987 9.99938V13.999H8.49951L8.49952 9.99938H4.49987ZM9.99938 9.99938L9.99938 13.999H13.999L13.999 9.99938H9.99938ZM15.4989 8.49952H19.4985V6.24971C19.4985 5.2833 18.7151 4.49987 17.7487 4.49987H15.4989V8.49952ZM13.999 4.49987H9.99938V8.49952H13.999V4.49987ZM4.49987 15.4989V17.7487C4.49987 18.7151 5.2833 19.4985 6.24971 19.4985H8.49951V15.4989H4.49987Z", INK), fill("M19.7649 12.2051C19.6737 12.2467 19.5847 12.2947 19.4985 12.3489C19.3565 12.4383 19.2221 12.5449 19.0984 12.6686L13.1965 18.5705C12.9317 18.8353 12.7261 19.1517 12.5917 19.4985C12.5514 19.6024 12.5174 19.7091 12.4902 19.8179L12.0327 21.6484C11.8336 22.4445 12.5547 23.1656 13.3508 22.9666L15.1813 22.5089C15.6534 22.3909 16.0846 22.1468 16.4287 21.8027L22.3306 15.9008C23.2231 15.0082 23.2231 13.5611 22.3306 12.6686C21.6789 12.0169 20.7316 11.8411 19.9203 12.141C19.9072 12.1459 19.8941 12.1508 19.8811 12.1559C19.842 12.1712 19.8033 12.1876 19.7649 12.2051Z", ORANGE)] },
    "star-filled": {
      layers: [
        shape("M12 3.5L14.6 8.8L20.5 9.65L16.2 13.8L17.22 19.7L12 16.9L6.78 19.7L7.8 13.8L3.5 9.65L9.4 8.8Z", YELLOW, ORANGE, 1.3),
      ],
    },
    // Confirmed navy squircle + white folded document + gold quill brand mark.
    "consorsoffice-logo": {
      layers: [
        fill("M6.2 1.5H17.8C20.9 1.5 22.5 3.1 22.5 6.2V17.8C22.5 20.9 20.9 22.5 17.8 22.5H6.2C3.1 22.5 1.5 20.9 1.5 17.8V6.2C1.5 3.1 3.1 1.5 6.2 1.5Z", "#0b254c"),
        fill("M6 4.2H14.6L17.4 7V19.6H6Z", "#ffffff"),
        fill("M6 13.4L17.4 11.4V19.6H6Z", "#f1f5f9"),
        fill("M14.6 4.2V7H17.4Z", "#cbd5e1"),
        ink2("M7.6 14.6H15.4 M7.6 16.4H15.4 M7.6 18.2H15.4", "#e2e8f0", 0.6),
        fill("M11.6 16.4L13.1 12.1C14.1 9.1 16.3 6.2 19.5 4.2C18.5 7.4 17.1 10.6 15.0 13.1L12.6 15.8Z", "#d4a234"),
        ink2("M11.7 16.5C13.4 12.2 15.8 8.3 19.1 4.8", "#f6d365", 0.7),
        ink2("M8.1 17.4C7.7 16.2 9.4 15.5 11.2 16.2C12.4 16.6 13.8 16.4 15.1 16.9", "#c59122", 0.85),
      ],
    },
    // Home navigation, view toggles and the more button use 24x24 source paths.
    home: { layers: [fill("M10.5495 2.53189C11.3874 1.82531 12.6126 1.82531 13.4505 2.5319L20.2005 8.224C20.7074 8.65152 21 9.2809 21 9.94406L21 19.2539C21 20.2204 20.2165 21.0039 19.25 21.0039H15.75C14.7835 21.0039 14 20.2204 14 19.2539L14 14.2468C14 14.1088 13.8881 13.9968 13.75 13.9968H10.25C10.1119 13.9968 9.99999 14.1088 9.99999 14.2468L9.99999 19.2539C9.99999 20.2204 9.2165 21.0039 8.25 21.0039H4.75C3.7835 21.0039 3 20.2204 3 19.2539V9.94406C3 9.2809 3.29255 8.65152 3.79952 8.224L10.5495 2.53189ZM12.4835 3.6786C12.2042 3.44307 11.7958 3.44307 11.5165 3.6786L4.76651 9.37071C4.59752 9.51321 4.5 9.72301 4.5 9.94406L4.5 19.2539C4.5 19.392 4.61193 19.5039 4.75 19.5039H8.25C8.38807 19.5039 8.49999 19.392 8.49999 19.2539L8.49999 14.2468C8.49999 13.2803 9.2835 12.4968 10.25 12.4968H13.75C14.7165 12.4968 15.5 13.2803 15.5 14.2468L15.5 19.2539C15.5 19.392 15.6119 19.5039 15.75 19.5039H19.25C19.3881 19.5039 19.5 19.392 19.5 19.2539L19.5 9.94406C19.5 9.72301 19.4025 9.51321 19.2335 9.37071L12.4835 3.6786Z", "var(--ui-text)")] },
    star: { layers: [fill("M10.7878 3.10215C11.283 2.09877 12.7138 2.09876 13.209 3.10215L15.567 7.87987L20.8395 8.64601C21.9468 8.80691 22.3889 10.1677 21.5877 10.9487L17.7724 14.6676L18.6731 19.9189C18.8622 21.0217 17.7047 21.8627 16.7143 21.342L11.9984 18.8627L7.28252 21.342C6.29213 21.8627 5.13459 21.0217 5.32374 19.9189L6.2244 14.6676L2.40916 10.9487C1.60791 10.1677 2.05005 8.80691 3.15735 8.64601L8.42988 7.87987L10.7878 3.10215ZM11.9984 4.03854L9.74008 8.61443C9.54344 9.01288 9.16332 9.28904 8.72361 9.35294L3.67382 10.0867L7.32788 13.6486C7.64606 13.9587 7.79125 14.4055 7.71614 14.8435L6.85353 19.8729L11.3702 17.4983C11.7635 17.2915 12.2333 17.2915 12.6266 17.4983L17.1433 19.8729L16.2807 14.8435C16.2056 14.4055 16.3508 13.9587 16.6689 13.6486L20.323 10.0867L15.2732 9.35294C14.8335 9.28904 14.4534 9.01288 14.2568 8.61443L11.9984 4.03854Z", "var(--ui-text)")] },
    "star-filled": {
      layers: [
        { ...fill("M10.7878 3.10215C11.283 2.09877 12.7138 2.09876 13.209 3.10215L15.567 7.87987L20.8395 8.64601C21.9468 8.80691 22.3889 10.1677 21.5877 10.9487L17.7724 14.6676L18.6731 19.9189C18.8622 21.0217 17.7047 21.8627 16.7143 21.342L11.9984 18.8627L7.28252 21.342C6.29213 21.8627 5.13459 21.0217 5.32374 19.9189L6.2244 14.6676L2.40916 10.9487C1.60791 10.1677 2.05005 8.80691 3.15735 8.64601L8.42988 7.87987L10.7878 3.10215Z", "#f6e04c"), stroke: "#e87a1f", width: 1.1, cap: "round", join: "round" },
      ],
    },
    "home-plus": { layers: [fill("M12 3.25C12.4142 3.25 12.75 3.58579 12.75 4V11.25H20C20.4142 11.25 20.75 11.5858 20.75 12C20.75 12.4142 20.4142 12.75 20 12.75H12.75V20C12.75 20.4142 12.4142 20.75 12 20.75C11.5858 20.75 11.25 20.4142 11.25 20V12.75H4C3.58579 12.75 3.25 12.4142 3.25 12C3.25 11.5858 3.58579 11.25 4 11.25H11.25V4C11.25 3.58579 11.5858 3.25 12 3.25Z", "var(--ui-text)")] },
    "view-list": { layers: [fill("M6.24788 16.0021C7.21437 16.0021 7.99788 16.7856 7.99788 17.7521V20.25C7.99788 21.2165 7.21437 22 6.24788 22H3.75C2.7835 22 2 21.2165 2 20.25V17.7521C2 16.7856 2.7835 16.0021 3.75 16.0021H6.24788ZM6.24788 17.5021H3.75C3.61193 17.5021 3.5 17.6141 3.5 17.7521V20.25C3.5 20.3881 3.61193 20.5 3.75 20.5H6.24788C6.38595 20.5 6.49788 20.3881 6.49788 20.25V17.7521C6.49788 17.6141 6.38595 17.5021 6.24788 17.5021ZM9.74809 18H21.2529C21.6671 18 22.0029 18.3358 22.0029 18.75C22.0029 19.1297 21.7207 19.4435 21.3547 19.4932L21.2529 19.5H9.74809C9.33388 19.5 8.99809 19.1642 8.99809 18.75C8.99809 18.3703 9.28025 18.0565 9.64632 18.0068L9.74809 18H21.2529H9.74809ZM6.24788 9.00106C7.21437 9.00106 7.99788 9.78456 7.99788 10.7511V13.2489C7.99788 14.2154 7.21437 14.9989 6.24788 14.9989H3.75C2.7835 14.9989 2 14.2154 2 13.2489V10.7511C2 9.78456 2.7835 9.00106 3.75 9.00106H6.24788ZM6.24788 10.5011H3.75C3.61193 10.5011 3.5 10.613 3.5 10.7511V13.2489C3.5 13.387 3.61193 13.4989 3.75 13.4989H6.24788C6.38595 13.4989 6.49788 13.387 6.49788 13.2489V10.7511C6.49788 10.613 6.38595 10.5011 6.24788 10.5011ZM9.74809 11H21.2529C21.6671 11 22.0029 11.3358 22.0029 11.75C22.0029 12.1297 21.7207 12.4435 21.3547 12.4932L21.2529 12.5H9.74809C9.33388 12.5 8.99809 12.1642 8.99809 11.75C8.99809 11.3703 9.28025 11.0565 9.64632 11.0068L9.74809 11H21.2529H9.74809ZM6.24788 2C7.21437 2 7.99788 2.7835 7.99788 3.75V6.24788C7.99788 7.21437 7.21437 7.99788 6.24788 7.99788H3.75C2.7835 7.99788 2 7.21437 2 6.24788V3.75C2 2.7835 2.7835 2 3.75 2H6.24788ZM6.24788 3.5H3.75C3.61193 3.5 3.5 3.61193 3.5 3.75V6.24788C3.5 6.38595 3.61193 6.49788 3.75 6.49788H6.24788C6.38595 6.49788 6.49788 6.38595 6.49788 6.24788V3.75C6.49788 3.61193 6.38595 3.5 6.24788 3.5ZM9.74809 4H21.2529C21.6671 4 22.0029 4.33579 22.0029 4.75C22.0029 5.1297 21.7207 5.44349 21.3547 5.49315L21.2529 5.5H9.74809C9.33388 5.5 8.99809 5.16421 8.99809 4.75C8.99809 4.3703 9.28025 4.05651 9.64632 4.00685L9.74809 4H21.2529H9.74809Z", "var(--ui-text)")] },
    "view-grid": { layers: [fill("M8.75 13C9.99264 13 11 14.0074 11 15.25V18.75C11 19.9926 9.99264 21 8.75 21H5.25C4.00736 21 3 19.9926 3 18.75V15.25C3 14.0074 4.00736 13 5.25 13H8.75ZM18.75 13C19.9926 13 21 14.0074 21 15.25V18.75C21 19.9926 19.9926 21 18.75 21H15.25C14.0074 21 13 19.9926 13 18.75V15.25C13 14.0074 14.0074 13 15.25 13H18.75ZM8.75 14.5H5.25C4.83579 14.5 4.5 14.8358 4.5 15.25V18.75C4.5 19.1642 4.83579 19.5 5.25 19.5H8.75C9.16421 19.5 9.5 19.1642 9.5 18.75V15.25C9.5 14.8358 9.16421 14.5 8.75 14.5ZM18.75 14.5H15.25C14.8358 14.5 14.5 14.8358 14.5 15.25V18.75C14.5 19.1642 14.8358 19.5 15.25 19.5H18.75C19.1642 19.5 19.5 19.1642 19.5 18.75V15.25C19.5 14.8358 19.1642 14.5 18.75 14.5ZM8.75 3C9.99264 3 11 4.00736 11 5.25V8.75C11 9.99264 9.99264 11 8.75 11H5.25C4.00736 11 3 9.99264 3 8.75V5.25C3 4.00736 4.00736 3 5.25 3H8.75ZM18.75 3C19.9926 3 21 4.00736 21 5.25V8.75C21 9.99264 19.9926 11 18.75 11H15.25C14.0074 11 13 9.99264 13 8.75V5.25C13 4.00736 14.0074 3 15.25 3H18.75ZM8.75 4.5H5.25C4.83579 4.5 4.5 4.83579 4.5 5.25V8.75C4.5 9.16421 4.83579 9.5 5.25 9.5H8.75C9.16421 9.5 9.5 9.16421 9.5 8.75V5.25C9.5 4.83579 9.16421 4.5 8.75 4.5ZM18.75 4.5H15.25C14.8358 4.5 14.5 4.83579 14.5 5.25V8.75C14.5 9.16421 14.8358 9.5 15.25 9.5H18.75C19.1642 9.5 19.5 9.16421 19.5 8.75V5.25C19.5 4.83579 19.1642 4.5 18.75 4.5Z", "var(--ui-text)")] },
    // Home extension rail: white format glyphs rendered inside colored circles from 24x24 source paths.
    "home-rail-template": { layers: [fill("M6.5 8.75C6.5 8.61193 6.61193 8.5 6.75 8.5H17.25C17.3881 8.5 17.5 8.61193 17.5 8.75V10.5H6.5V8.75ZM6.5 12V15.25C6.5 15.3881 6.61193 15.5 6.75 15.5H9V12H6.5ZM17.25 15.5H10.5V12H17.5V15.25C17.5 15.3881 17.3881 15.5 17.25 15.5ZM2 6.75C2 5.23122 3.23122 4 4.75 4H19.25C20.7688 4 22 5.23122 22 6.75V17.25C22 18.7688 20.7688 20 19.25 20H4.75C3.23122 20 2 18.7688 2 17.25V6.75ZM6.75 7C5.7835 7 5 7.7835 5 8.75V15.25C5 16.2165 5.7835 17 6.75 17H17.25C18.2165 17 19 16.2165 19 15.25V8.75C19 7.7835 18.2165 7 17.25 7H6.75Z", "#ffffff")] },
    "home-rail-doc": { layers: [fill("M12 8V2H6C4.89543 2 4 2.89543 4 4V20C4 21.1046 4.89543 22 6 22H18C19.1046 22 20 21.1046 20 20V10H14C12.8954 10 12 9.10457 12 8ZM8.25 11.5H15.75C16.1642 11.5 16.5 11.8358 16.5 12.25C16.5 12.6642 16.1642 13 15.75 13H8.25C7.83579 13 7.5 12.6642 7.5 12.25C7.5 11.8358 7.83579 11.5 8.25 11.5ZM8.25 14.25H15.75C16.1642 14.25 16.5 14.5858 16.5 15C16.5 15.4142 16.1642 15.75 15.75 15.75H8.25C7.83579 15.75 7.5 15.4142 7.5 15C7.5 14.5858 7.83579 14.25 8.25 14.25ZM8.25 17H15.75C16.1642 17 16.5 17.3358 16.5 17.75C16.5 18.1642 16.1642 18.5 15.75 18.5H8.25C7.83579 18.5 7.5 18.1642 7.5 17.75C7.5 17.3358 7.83579 17 8.25 17ZM13.5 8V2.5L19.5 8.5H14C13.7239 8.5 13.5 8.27614 13.5 8Z", "#ffffff")] },
    "home-rail-pages": { layers: [fill("M15.8911 3.04727C17.2885 1.64967 19.5543 1.6496 20.9519 3.04712C22.3493 4.44453 22.3493 6.71015 20.952 8.10763L20.0606 8.99918C21.3252 10.2688 21.3236 12.3231 20.0559 13.5907L18.2725 15.3741C17.9796 15.667 17.5048 15.667 17.2119 15.3741C16.919 15.0812 16.919 14.6064 17.2119 14.3135L18.9953 12.5301C19.6771 11.8482 19.6787 10.7437 19 10.0599L9.00191 20.0591C8.59546 20.4656 8.08418 20.7514 7.52498 20.8845L2.92373 21.98C2.67037 22.0404 2.40385 21.9649 2.21968 21.7808C2.03552 21.5966 1.96009 21.3301 2.02041 21.0767L3.116 16.4753C3.2491 15.9162 3.5347 15.4051 3.94103 14.9987L15.8911 3.04727Z", "#ffffff")] },
    "home-rail-hwp": {
      layers: [
        fill(circle(12, 4.15, 2.2), "#ffffff"),
        fill("M5.1 7.63H18.9A1.1 1.1 0 0 1 20 8.73V9.57A1.1 1.1 0 0 1 18.9 10.67H5.1A1.1 1.1 0 0 1 4 9.57V8.73A1.1 1.1 0 0 1 5.1 7.63Z", "#ffffff"),
        ink2(circle(12, 16.15, 4.38), "#ffffff", 2.92),
      ],
    },
    "home-rail-sheet": { layers: [fill("M9.5 21H14.5V16H9.5L9.5 21ZM16 21H17.75C19.5449 21 21 19.5449 21 17.75V16H16V21ZM21 14.5V9.5H16L16 14.5H21ZM21 8V6.25C21 4.45507 19.5449 3 17.75 3H16V8H21ZM14.5 3H9.5L9.5 8H14.5V3ZM8 3H6.25C4.45507 3 3 4.45507 3 6.25V8H8L8 3ZM3 9.5V14.5H8V9.5H3ZM3 16V17.75C3 19.5449 4.45507 21 6.25 21H8L8 16H3ZM14.5 9.5L14.5 14.5H9.5V9.5H14.5Z", "#ffffff")] },
    "home-rail-slide": { layers: [fill("M2 6.75C2 5.23122 3.23122 4 4.75 4H19.25C20.7688 4 22 5.23122 22 6.75V17.25C22 18.7688 20.7688 20 19.25 20H4.75C3.23122 20 2 18.7688 2 17.25V6.75ZM6.75 8C6.33579 8 6 8.33579 6 8.75C6 9.16421 6.33579 9.5 6.75 9.5H11.25C11.6642 9.5 12 9.16421 12 8.75C12 8.33579 11.6642 8 11.25 8H6.75ZM6.75 11C6.33579 11 6 11.3358 6 11.75C6 12.1642 6.33579 12.5 6.75 12.5H15.25C15.6642 12.5 16 12.1642 16 11.75C16 11.3358 15.6642 11 15.25 11H6.75ZM6 14.75C6 15.1642 6.33579 15.5 6.75 15.5H13.25C13.6642 15.5 14 15.1642 14 14.75C14 14.3358 13.6642 14 13.25 14H6.75C6.33579 14 6 14.3358 6 14.75Z", "#ffffff")] },
    "home-rail-base": { layers: [fill("M12 10C16.4183 10 20 8.20914 20 6C20 3.79086 16.4183 2 12 2C7.58172 2 4 3.79086 4 6C4 8.20914 7.58172 10 12 10ZM18.3277 10.1701C18.9156 9.87611 19.4979 9.50399 20 9.05337V18C20 20.2091 16.4183 22 12 22C7.58172 22 4 20.2091 4 18V9.05337C4.50211 9.50399 5.08441 9.87611 5.67233 10.1701C7.36922 11.0185 9.60849 11.5 12 11.5C14.3915 11.5 16.6308 11.0185 18.3277 10.1701Z", "#ffffff")] },
    "home-rail-board": { layers: [fill("M11.5 21H6.25C4.45507 21 3 19.5449 3 17.75V9.5H11.5V21ZM21 17.75C21 19.5449 19.5449 21 17.75 21H13V16H21V17.75ZM17.75 3C19.5449 3 21 4.45507 21 6.25V14.5H13V3H17.75ZM11.5 8H3V6.25C3 4.45507 4.45507 3 6.25 3H11.5V8Z", "#ffffff")] },
    "home-rail-pdf": { layers: [fill("M3.75 15C5.13071 15 6.25 16.1193 6.25 17.5C6.25 18.8807 5.13071 20 3.75 20H2.5V21.25C2.5 21.6642 2.16421 22 1.75 22C1.33579 22 1 21.6642 1 21.25V15.75C1 15.3358 1.33579 15 1.75 15H3.75ZM2.5 18.5H3.75C4.30228 18.5 4.75 18.0523 4.75 17.5C4.75 16.9477 4.30228 16.5 3.75 16.5H2.5V18.5ZM9.25 15C10.7688 15 12 16.2312 12 17.75V19.25C12 20.7688 10.7688 22 9.25 22H7.75C7.33579 22 7 21.6642 7 21.25V15.75C7 15.3358 7.33579 15 7.75 15H9.25ZM8.5 20.5H9.25C9.94036 20.5 10.5 19.9404 10.5 19.25V17.75C10.5 17.0596 9.94036 16.5 9.25 16.5H8.5V20.5ZM16.75 15C17.1642 15 17.5 15.3358 17.5 15.75C17.5 16.1642 17.1642 16.5 16.75 16.5H14.5V18H16.25C16.6642 18 17 18.3358 17 18.75C17 19.1642 16.6642 19.5 16.25 19.5H14.5V21.25C14.5 21.6642 14.1642 22 13.75 22C13.3358 22 13 21.6642 13 21.25V15.75C13 15.3358 13.3358 15 13.75 15H16.75ZM12 8C12 9.10457 12.8954 10 14 10H20V20C20 21.1046 19.1046 22 18 22H15.3291C15.4374 21.7724 15.5 21.5188 15.5 21.25V20.5H16.25C17.2165 20.5 18 19.7165 18 18.75C18 18.2011 17.747 17.7115 17.3516 17.3906C18.0212 17.145 18.5 16.5047 18.5 15.75C18.5 14.7835 17.7165 14 16.75 14H13.75C12.9481 14 12.2734 14.5397 12.0664 15.2754C11.3792 14.4938 10.3725 14 9.25 14H7.75C7.05913 14 6.46324 14.4011 6.17871 14.9824C5.60526 14.4291 4.84445 14.0686 4 14.0088V4C4 2.89543 4.89543 2 6 2H12V8ZM19.5 8.5H14C13.7239 8.5 13.5 8.27614 13.5 8V2.5L19.5 8.5Z", "#ffffff")] },
    "home-rail-convert": { layers: [fill("M15.2074 2.29057L19.2074 6.28634C19.5681 6.6466 19.5961 7.21375 19.2914 7.60621L19.2082 7.70046L15.2082 11.7057C14.818 12.0965 14.1848 12.0969 13.794 11.7066C13.4333 11.3464 13.4052 10.7792 13.71 10.3867L13.7931 10.2924L16.0837 7.99905L5.5 7.99906C4.98716 7.99906 4.56449 7.61302 4.50673 7.11568L4.5 6.99906C4.5 6.48622 4.88604 6.06355 5.38338 6.00579L5.5 5.99906L16.0907 5.99905L13.7939 3.70553C13.4333 3.34523 13.4052 2.77802 13.7101 2.38557L13.7932 2.29131C14.1535 1.93064 14.7207 1.90261 15.1132 2.20743L15.2074 2.29057L19.2074 6.28634L15.2074 2.29057ZM19.4907 16.8824L19.4975 16.9991C19.4975 17.5119 19.1114 17.9346 18.6141 17.9923L18.4975 17.9991L7.91368 17.999L10.2075 20.2916C10.5681 20.6519 10.5961 21.2192 10.2913 21.6116L10.2081 21.7058C9.8478 22.0665 9.28058 22.0945 8.88815 21.7896L8.7939 21.7065L4.7939 17.7103C4.43325 17.3499 4.40525 16.7827 4.71009 16.3903L4.79324 16.296L8.79324 12.2923C9.18358 11.9016 9.81674 11.9013 10.2075 12.2916C10.5681 12.6519 10.5961 13.2192 10.2913 13.6116L10.2081 13.7058L7.91768 15.999L18.4975 15.9991C19.0103 15.9991 19.433 16.3851 19.4907 16.8824L19.4975 16.9991L19.4907 16.8824Z", "#ffffff")] },
    // Home recent document file icons: colored source glyphs for each format.
    "home-file-doc": { layers: [fill("M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m7 1.5V9h5.5zM7 13l1.5 7h2l1.5-3 1.5 3h2l1.5-7h1v-2h-4v2h1l-.9 4.2L13 15h-2l-1.1 2.2L9 13h1v-2H6v2z", "#01579b")] },
    "home-file-pages": { layers: [{ d: "M0 0h24v24H0z", fill: "none", stroke: "none" }, fill("M8 16h8v2H8zm0-4h8v2H8zm6-10H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8zm4 18H6V4h7v5h5z", "#42a5f5")] },
    "home-file-hwp": {
      layers: [
        fill("M5.25 2H15.25L20 6.75V20.75A1.25 1.25 0 0 1 18.75 22H5.25A1.25 1.25 0 0 1 4 20.75V3.25A1.25 1.25 0 0 1 5.25 2Z", "#1b80f9"),
        fill("M15.25 2L20 6.75H16.5A1.25 1.25 0 0 1 15.25 5.5Z", "#0144cc"),
        fill("M6 8H6.9V9.75H8.5V8H9.4V12.6H8.5V10.5H6.9V12.6H6Z", "#ffffff"),
        fill("M10 8H10.8L11.55 12.6H10.9ZM11.8 8H12.72L11.8 12.6H11ZM12.1 8H12.65L13.75 12.6H12.875ZM13.85 8H14.68L13.75 12.6H12.875Z", "#ffffff"),
        fill("M15.375 8H17C18 8 18.6 8.55 18.6 9.45C18.6 10.35 18 10.95 17 10.95H16.25V12.6H15.375ZM16.25 8.8V10.25H16.95C17.35 10.25 17.6 9.95 17.6 9.5C17.6 9.05 17.35 8.8 16.95 8.8Z", "#ffffff"),
        fill(circle(16.6, 14.5, 0.95), "#6da6fb"),
        fill("M13.7 16.05H20V17.25H13.7A0.6 0.6 0 0 1 13.1 16.65A0.6 0.6 0 0 1 13.7 16.05Z", "#6da6fb"),
        fill("M14.934 22A2.7 2.7 0 1 1 18.266 22Z" + circle(16.6, 19.875, 1.3), "#6da6fb"),
      ],
    },
    "home-file-sheet": { layers: [fill("M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m7 1.5V9h5.5zm4 7.5h-4v2h1l-2 1.67L10 13h1v-2H7v2h1l3 2.5L8 18H7v2h4v-2h-1l2-1.67L14 18h-1v2h4v-2h-1l-3-2.5 3-2.5h1z", "#8bc34a")] },
    "home-file-slide": { layers: [fill("M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m7 1.5V9h5.5zM8 11v2h1v6H8v1h4v-1h-1v-2h2a3 3 0 0 0 3-3 3 3 0 0 0-3-3zm5 2a1 1 0 0 1 1 1 1 1 0 0 1-1 1h-2v-2z", "#e64a19")] },
    "home-file-base": { layers: [{ ...fill("M16 24c-5.525 0-10-.9-10-2v4c0 1.1 4.475 2 10 2s10-.9 10-2v-4c0 1.1-4.475 2-10 2m0-8c-5.525 0-10-.9-10-2v4c0 1.1 4.475 2 10 2s10-.9 10-2v-4c0 1.1-4.475 2-10 2m0-12C10.477 4 6 4.895 6 6v4c0 1.1 4.475 2 10 2s10-.9 10-2V6c0-1.105-4.477-2-10-2", "#ffca28"), transform: "scale(0.75)" }] },
    "home-file-board": { layers: [fill("M11.5 21H6.25C4.45507 21 3 19.5449 3 17.75V9.5H11.5V21ZM21 17.75C21 19.5449 19.5449 21 17.75 21H13V16H21V17.75ZM17.75 3C19.5449 3 21 4.45507 21 6.25V14.5H13V3H17.75ZM11.5 8H3V6.25C3 4.45507 4.45507 3 6.25 3H11.5V8Z", "#0d9488")] },
    "home-file-pdf": { layers: [fill("M13 9h5.5L13 3.5zM6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m4.93 10.44c.41.9.93 1.64 1.53 2.15l.41.32c-.87.16-2.07.44-3.34.93l-.11.04.5-1.04c.45-.87.78-1.66 1.01-2.4m6.48 3.81c.18-.18.27-.41.28-.66.03-.2-.02-.39-.12-.55-.29-.47-1.04-.69-2.28-.69l-1.29.07-.87-.58c-.63-.52-1.2-1.43-1.6-2.56l.04-.14c.33-1.33.64-2.94-.02-3.6a.85.85 0 0 0-.61-.24h-.24c-.37 0-.7.39-.79.77-.37 1.33-.15 2.06.22 3.27v.01c-.25.88-.57 1.9-1.08 2.93l-.96 1.8-.89.49c-1.2.75-1.77 1.59-1.88 2.12-.04.19-.02.36.05.54l.03.05.48.31.44.11c.81 0 1.73-.95 2.97-3.07l.18-.07c1.03-.33 2.31-.56 4.03-.75 1.03.51 2.24.74 3 .74.44 0 .74-.11.91-.3m-.41-.71.09.11c-.01.1-.04.11-.09.13h-.04l-.19.02c-.46 0-1.17-.19-1.9-.51.09-.1.13-.1.23-.1 1.4 0 1.8.25 1.9.35M7.83 17c-.65 1.19-1.24 1.85-1.69 2 .05-.38.5-1.04 1.21-1.69zm3.02-6.91c-.23-.9-.24-1.63-.07-2.05l.07-.12.15.05c.17.24.19.56.09 1.1l-.03.16-.16.82z", "#ef5350")] },
    "home-file-convert": { layers: [fill("M15.2074 2.29057L19.2074 6.28634C19.5681 6.6466 19.5961 7.21375 19.2914 7.60621L19.2082 7.70046L15.2082 11.7057C14.818 12.0965 14.1848 12.0969 13.794 11.7066C13.4333 11.3464 13.4052 10.7792 13.71 10.3867L13.7931 10.2924L16.0837 7.99905L5.5 7.99906C4.98716 7.99906 4.56449 7.61302 4.50673 7.11568L4.5 6.99906C4.5 6.48622 4.88604 6.06355 5.38338 6.00579L5.5 5.99906L16.0907 5.99905L13.7939 3.70553C13.4333 3.34523 13.4052 2.77802 13.7101 2.38557L13.7932 2.29131C14.1535 1.93064 14.7207 1.90261 15.1132 2.20743L15.2074 2.29057L19.2074 6.28634L15.2074 2.29057ZM19.4907 16.8824L19.4975 16.9991C19.4975 17.5119 19.1114 17.9346 18.6141 17.9923L18.4975 17.9991L7.91368 17.999L10.2075 20.2916C10.5681 20.6519 10.5961 21.2192 10.2913 21.6116L10.2081 21.7058C9.8478 22.0665 9.28058 22.0945 8.88815 21.7896L8.7939 21.7065L4.7939 17.7103C4.43325 17.3499 4.40525 16.7827 4.71009 16.3903L4.79324 16.296L8.79324 12.2923C9.18358 11.9016 9.81674 11.9013 10.2075 12.2916C10.5681 12.6519 10.5961 13.2192 10.2913 13.6116L10.2081 13.7058L7.91768 15.999L18.4975 15.9991C19.0103 15.9991 19.433 16.3851 19.4907 16.8824L19.4975 16.9991L19.4907 16.8824Z", "#64748b")] },
    // Sheet hyperlink dialog left-rail target icons (PD-1085): 1:1 redraws measured from the reference app's
    // Insert Hyperlink vertical menu (기존 파일/웹 페이지, 현재 문서, 새 문서 만들기, 전자 메일 주소).
    "sheet-link-target-web": {
      layers: [
        fill("M2 1.5H14.5V21H2Z", "#f8f8f5"),
        { d: "M2 21V1.5H14.5", fill: "none", stroke: "#8f8d89", width: 1.2, join: "round" },
        { d: "M14.5 1.5V21H2", fill: "none", stroke: "#161616", width: 1.3, join: "round" },
        { d: "M4.5 5.5H8.5 M4.5 8.5H8.5 M4.5 11.5H8.5 M4.5 14.5H8.5", fill: "none", stroke: "#b5b3ae", width: 1.1 },
        fill("M7.5 3.5H18L22 7.5V22.5H7.5Z", "#fefcf0"),
        { d: "M9.5 5.5H17.2L20 8.3V20.5H9.5Z", fill: "none", stroke: "#e6cc5c", width: 1.1, dash: "1.6 1.6" },
        { d: "M7.5 22.5V3.5H18", fill: "none", stroke: "#8d8c8a", width: 1.2, join: "round" },
        { d: "M18 3.5L22 7.5V22.5H7.5 M18 3.5V7.5H22", fill: "none", stroke: "#151515", width: 1.3, join: "round" },
        { d: circle(14.8, 13.5, 4.4), fill: "#1a9bd8", stroke: "#121515", width: 1.3 },
        fill("M12.2 11.2A3.2 3.2 0 0 1 16.4 10.6A2.6 2.6 0 0 0 13 13.5Z", "#39c7f0"),
        fill("M12 12.2C12.8 11.5 14 12.1 14.3 13.2C14.6 14.3 13.4 15.6 12.2 15.2C11.2 14.8 11.2 12.9 12 12.2Z M15.6 10.5C16.8 10.8 17.8 12 17.5 13.4C17.2 14.6 16.2 14.9 15.5 14.2C15 13.6 15 11.2 15.6 10.5Z", "#017843"),
      ],
    },
    "sheet-link-target-doc": {
      layers: [
        fill("M6 1.5H17.5L21.5 5.5V22.5H6Z", "#f5f5f5"),
        { d: "M6 22.5V1.5H17.5", fill: "none", stroke: "#908f8d", width: 1.2, join: "round" },
        { d: "M17.5 1.5L21.5 5.5V22.5H6 M17.5 1.5V5.5H21.5", fill: "none", stroke: "#151414", width: 1.3, join: "round" },
        { d: "M9 4.5H14.5 M14.5 16H18.5", fill: "none", stroke: "#3674d7", width: 1.4, cap: "round" },
        { d: "M9 8H13 M9 11H13 M15 8H18.5V13H15Z M9 18.8H18.5", fill: "none", stroke: "#9a9895", width: 1.2, join: "round" },
        { d: "M4.8 7.5C2.2 9.5 2.2 13.8 5.2 15.2H7.2V18L12.2 14L7.2 10V12.8H5.8C4.4 12.2 4.3 9.8 6 8.6Z", fill: "#0151cc", stroke: "#0151cc", width: 0.5, join: "round" },
      ],
    },
    "sheet-link-target-new": {
      layers: [
        fill("M6.5 2.5H17.5L21.5 6.5V22.5H6.5Z", "#f4f3f3"),
        { d: "M6.5 22.5V2.5H17.5", fill: "none", stroke: "#8f8d89", width: 1.2, join: "round" },
        { d: "M17.5 2.5L21.5 6.5V22.5H6.5 M17.5 2.5V6.5H21.5", fill: "none", stroke: "#161616", width: 1.3, join: "round" },
        { d: "M9.5 9H13.5 M9.5 12H13.5 M15.2 9H18.8V13.5H15.2Z M9.5 16.2H18.8 M9.5 19.2H18.8", fill: "none", stroke: "#b5b2ac", width: 1.2, join: "round" },
        { d: "M6.5 1.2V11.8 M1.2 6.5H11.8 M2.7 2.7L10.3 10.3 M10.3 2.7L2.7 10.3", fill: "none", stroke: "#c89b14", width: 1.7, cap: "round" },
        { d: "M6.5 2.2V10.8 M2.2 6.5H10.8 M3.4 3.4L9.6 9.6 M9.6 3.4L3.4 9.6", fill: "none", stroke: "#fdda2c", width: 1.1, cap: "round" },
        fill(circle(6.5, 6.5, 1.5), "#fff6a8"),
      ],
    },
    "sheet-link-target-email": {
      layers: [
        fill("M6.5 1.5H17.5L21.5 5.5V21H6.5Z", "#f5f4f3"),
        { d: "M6.5 21V1.5H17.5", fill: "none", stroke: "#908e8a", width: 1.2, join: "round" },
        { d: "M17.5 1.5L21.5 5.5V21H6.5 M17.5 1.5V5.5H21.5", fill: "none", stroke: "#151513", width: 1.3, join: "round" },
        { d: "M9.5 5.2H14.5 M9.5 8.2H14 M15.5 7.5H18.8V12H15.5Z M16.5 15.5H18.8", fill: "none", stroke: "#b5b2ac", width: 1.2, join: "round" },
        fill("M1.8 12.2H15.8V22.5H1.8Z", "#fefcf0"),
        fill("M2.8 13.2L8.8 17.8L14.8 13.2H2.8Z", "#f6e27a"),
        { d: "M1.8 22.5V12.2H15.8 M2.4 12.8L8.8 17.8L15.2 12.8 M2.4 21.8L6.6 17.4 M15.2 21.8L11 17.4", fill: "none", stroke: "#908e8a", width: 1.15, join: "round" },
        { d: "M15.8 12.2V22.5H1.8", fill: "none", stroke: "#151513", width: 1.3, join: "round" },
      ],
    },
    // DOC Mailings 1:1 reference-capture icons (PD-1118 rework: Create, Write & Insert Fields, Finish & Merge).
    "mail-envelope": {
      layers: [
        shape("M2.5 5.5H21.5V18.5H2.5Z", PAL, INK, 1.4),
        fill("M16.5 7.5H19.5V10.5H16.5Z", BLUE),
        ink2("M5 9.5H10.5 M8.5 13.5H16.5 M8.5 16H14.5", MUTED, 1.2),
      ],
    },
    "mail-label": {
      layers: [
        shape("M4.5 2.5H17.5V20.5H4.5Z", PAL, INK, 1.4),
        ink2("M7 6H15 M7 8.5H12.5 M7 13.5H11 M7 16H10", MUTED, 1.1),
        shape("M11 12.5H21.5V20.5H11Z", PAL, BLUE, 1.4),
        ink2("M11.5 13L16.25 16.8L21 13", BLUE, 1.3),
      ],
    },
    "mail-address-block": {
      layers: [
        shape("M5 2.5H15.5L19.5 6.5V21.5H5Z", PAL, INK, 1.4),
        ink2("M15.5 2.5V6.5H19.5", INK, 1.3),
        shape("M7.5 6.5H13.5V11H7.5Z", PAL, BLUE, 1.3),
        ink2("M9 8.75H12 M7.5 14H16.5 M7.5 17H16.5 M7.5 19.5H13.5", MUTED, 1.2),
      ],
    },
    "mail-greeting-line": {
      layers: [
        shape("M5 2.5H15.5L19.5 6.5V21.5H5Z", PAL, INK, 1.4),
        ink2("M15.5 2.5V6.5H19.5", INK, 1.3),
        ink2("M7.5 7H12.5", MUTED, 1.2),
        shape("M7.5 9.5H14.5V12.5H7.5Z", PAL, BLUE, 1.3),
        ink2("M7.5 15.5H16.5 M7.5 18.5H14", MUTED, 1.2),
      ],
    },
    "mail-rules": {
      layers: [
        shape("M4.5 2.5H13.5L17.5 6.5V19.5H4.5Z", PAL, INK, 1.4),
        ink2("M13.5 2.5V6.5H17.5", INK, 1.3),
        ink2("M13.2 12.2C13.2 10.6 14.5 9.5 16.2 9.5C17.9 9.5 19 10.6 19 12C19 13.4 17.5 14 16.8 14.8C16.3 15.3 16.2 15.8 16.2 16.8", BLUE, 1.7),
        fill(circle(16.2, 19.6, 1), BLUE),
      ],
    },
    "mail-match-fields": {
      layers: [
        shape("M3.5 4H10.5V11H3.5Z", PAL, INK, 1.4),
        shape("M13.5 13H20.5V20H13.5Z", PAL, INK, 1.4),
        ink2("M13 6.5H17V10.5 M15 8.5L17 10.5L19 8.5", BLUE, 1.4),
        ink2("M11 17.5H7V13.5 M5 15.5L7 13.5L9 15.5", BLUE, 1.4),
      ],
    },
    "mail-edit-individual": {
      layers: [
        shape("M4 3H13.5L16.5 6V16.5H4Z", PAL, MUTED, 1.2),
        shape("M9.5 7.5H18L21 10.5V21H9.5Z", PAL, INK, 1.4),
        ink2("M18 7.5V10.5H21", INK, 1.2),
        ink2("M6.5 14.5V20.5 M3.5 17.5H9.5", BLUE, 1.8),
      ],
    },
    "mail-print-docs": {
      layers: [
        shape("M4 2.5H13.5L16.5 5.5V15H4Z", PAL, INK, 1.3),
        shape("M11.5 10.5H19.5V13H11.5Z", PAL, BLUE, 1.2),
        shape("M9.5 13H21.5V18.5H9.5Z", PAL, INK, 1.4),
        shape("M12 16.5H19V21.5H12Z", PAL, BLUE, 1.3),
      ],
    },
    // Batch 23 reference icons (PD-1087): navigation disclosure triangles, search+options combo, jump-to-top bar+triangle,
    // 5-sector colour wheel for "다른 색…", and the 15 individual WordArt gallery illustrations matched to the reference screenshots.
    "nav-disclosure-open": {
      layers: [fill("M16.5 7.5V16.5H7.5Z", MUTED)],
    },
    "nav-disclosure-closed": {
      layers: [{ d: "M8.5 6.5L15.5 12L8.5 17.5Z", fill: "none", stroke: MUTED, width: 1.6, join: "round" }],
    },
    "nav-search-options": {
      layers: [
        { d: circle(10.8, 9.4, 4.6), fill: "none", stroke: BLUE, width: 1.8 },
        { d: "M7.5 12.7L3.4 16.8", fill: "none", stroke: BLUE, width: 2.1, cap: "round" },
        fill("M16.4 10.6H21.6L19 13.8Z", MUTED),
      ],
    },
    "nav-jump-top": {
      layers: [
        fill("M6.5 7.4H17.5V9.1H6.5Z", MUTED),
        fill("M12 10.6L17.4 16.6H6.6Z", MUTED),
      ],
    },
    "color-wheel-palette": {
      layers: [
        // 5 equal 72-degree sectors centered at (12, 12), r=9.2, matching the reference "다른 색…" colour wheel.
        { d: "M12 12L12 2.8A9.2 9.2 0 0 1 20.75 9.16Z", fill: "#eab854", stroke: "#ffffff", width: 0.9, join: "round" },
        { d: "M12 12L20.75 9.16A9.2 9.2 0 0 1 17.41 19.44Z", fill: "#5d9b82", stroke: "#ffffff", width: 0.9, join: "round" },
        { d: "M12 12L17.41 19.44A9.2 9.2 0 0 1 6.59 19.44Z", fill: "#4472b8", stroke: "#ffffff", width: 0.9, join: "round" },
        { d: "M12 12L6.59 19.44A9.2 9.2 0 0 1 3.25 9.16Z", fill: "#ca3e37", stroke: "#ffffff", width: 0.9, join: "round" },
        { d: "M12 12L3.25 9.16A9.2 9.2 0 0 1 12 2.8Z", fill: "#e86d2c", stroke: "#ffffff", width: 0.9, join: "round" },
        { d: circle(12, 12, 9.2), fill: "none", stroke: MUTED, width: 0.5, strokeOpacity: 0.35 },
      ],
    },
    // PD-1108: 소리 녹음 단추. 참조 캡처의 어두운 원 테두리와 빨간 속 점(#ed3d3b)을 옮겼다.
    "audio-record": {
      layers: [
        { d: circle(12, 12, 10), fill: "none", stroke: "var(--ui-text)", width: 2 },
        { d: circle(12, 12, 5), fill: "#ed3d3b" },
      ],
    },
  });

  // 15 individual WordArt gallery illustrations (PD-1087), measured 1:1 against the reference 5×3 gallery screenshot.
  const WA_A = "M10.65 3.1H13.35L19.55 20.7H16.8L15.18 15.9H8.82L7.2 20.7H4.45ZM12 6.35L9.65 13.55H14.35Z";
  const WA_A_TOP = "M10.8 2.2H13.2L18.4 16.3H16.05L14.7 12.45H9.3L7.95 16.3H5.6ZM12 4.8L10 10.55H14Z";
  const WA_A_REFL = "M5.6 17.1H7.95L9.3 20.95H14.7L16.05 17.1H18.4L16.6 22.2H14.1L13.2 19.6H10.8L9.9 22.2H7.4Z";
  const waPath = (fillVal, extra = {}) => ({ d: WA_A, fill: fillVal, fillRule: "evenodd", ...extra });
  Object.assign(COLOR_ICONS, {
    // Row 1: Black shadow, Blue shadow, Peach/Orange outline, White/Blue outline+shadow, Gold soft bevel
    "wordart-style-0": {
      layers: [
        waPath("#000000", { opacity: 0.28, transform: "translate(0.75, 1.05)" }),
        waPath("#000000"),
      ],
    },
    "wordart-style-1": {
      layers: [
        waPath("#2b4c7e", { opacity: 0.28, transform: "translate(0.75, 1.05)" }),
        waPath("#5b9bd5"),
      ],
    },
    "wordart-style-2": {
      layers: [
        waPath("#f8cbad", { stroke: "#ed7d31", width: 1.05, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-3": {
      layers: [
        waPath("#2b4c7e", { opacity: 0.26, transform: "translate(0.7, 1.0)" }),
        waPath("#ffffff", { stroke: "#4472c4", width: 1.15, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-4": {
      defs: [{ kind: "linear", id: "wa4", x1: "0%", y1: "0%", x2: "0%", y2: "100%", stops: [["0%", "#ffe699"], ["45%", "#ffc000"], ["100%", "#bf9000"]] }],
      layers: [
        waPath("#8f6b00", { opacity: 0.3, transform: "translate(0.7, 1.0)" }),
        waPath("url(#wa4)", { stroke: "#bf9000", width: 0.9, join: "round", paintOrder: "stroke fill" }),
        waPath("none", { stroke: "#fff2cc", width: 0.55, opacity: 0.85, transform: "translate(-0.25, -0.25)" }),
      ],
    },
    // Row 2: Gray vertical gradient, Blue gradient + reflection, Yellow/Gold outline, White/Blue glow, Gray metallic bevel
    "wordart-style-5": {
      defs: [{ kind: "linear", id: "wa5", x1: "0%", y1: "0%", x2: "0%", y2: "100%", stops: [["0%", "#595959"], ["62%", "#9e9e9e"], ["100%", "#c8c8c8"]] }],
      layers: [waPath("url(#wa5)")],
    },
    "wordart-style-6": {
      defs: [
        { kind: "linear", id: "wa6", x1: "0%", y1: "0%", x2: "0%", y2: "100%", stops: [["0%", "#2f5597"], ["100%", "#5b9bd5"]] },
        { kind: "linear", id: "wa6r", x1: "0%", y1: "0%", x2: "0%", y2: "100%", stops: [["0%", "#5b9bd5", 0.55], ["100%", "#5b9bd5", 0.04]] },
      ],
      layers: [
        { d: WA_A_REFL, fill: "url(#wa6r)", fillRule: "evenodd" },
        { d: WA_A_TOP, fill: "url(#wa6)", fillRule: "evenodd" },
      ],
    },
    "wordart-style-7": {
      layers: [
        waPath("#bf9000", { opacity: 0.25, transform: "translate(0.65, 0.95)" }),
        waPath("#ffe699", { stroke: "#ffc000", width: 1.1, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-8": {
      layers: [
        waPath("none", { stroke: "#5b9bd5", width: 3.1, strokeOpacity: 0.26, join: "round" }),
        waPath("none", { stroke: "#5b9bd5", width: 2.0, strokeOpacity: 0.42, join: "round" }),
        waPath("#ffffff", { stroke: "#5b9bd5", width: 1.05, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-9": {
      defs: [{ kind: "linear", id: "wa9", x1: "0%", y1: "0%", x2: "100%", y2: "100%", stops: [["0%", "#b8b8b8"], ["50%", "#7f7f7f"], ["100%", "#404040"]] }],
      layers: [
        waPath("#262626", { opacity: 0.42, transform: "translate(0.85, 0.9)" }),
        waPath("url(#wa9)", { stroke: "#4a4a4a", width: 0.85, join: "round", paintOrder: "stroke fill" }),
        waPath("none", { stroke: "#e5e5e5", width: 0.5, opacity: 0.75, transform: "translate(-0.25, -0.25)" }),
      ],
    },
    // Row 3: Black+white outline+dark shadow, Black+white outline+blue shadow, Blue+white outline+shadow, Orange+white outline+shadow, Light silver embossed
    "wordart-style-10": {
      layers: [
        waPath("#767676", { transform: "translate(1.0, 1.15)" }),
        waPath("#000000", { stroke: "#ffffff", width: 1.6, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-11": {
      layers: [
        waPath("#4472c4", { stroke: "#4472c4", width: 0.9, join: "round", transform: "translate(0.9, 1.05)" }),
        waPath("#000000", { stroke: "#ffffff", width: 1.6, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-12": {
      layers: [
        waPath("#8faadc", { transform: "translate(1.0, 1.15)" }),
        waPath("#4472c4", { stroke: "#ffffff", width: 1.5, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-13": {
      layers: [
        waPath("none", { stroke: "#ed7d31", width: 2.6, strokeOpacity: 0.34, join: "round", transform: "translate(0.7, 0.85)" }),
        waPath("#ffffff", { stroke: "#ed7d31", width: 1.5, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    "wordart-style-14": {
      defs: [{ kind: "linear", id: "wa14", x1: "0%", y1: "0%", x2: "0%", y2: "100%", stops: [["0%", "#e2e2e2"], ["100%", "#cfcfcf"]] }],
      layers: [
        waPath("#9e9e9e", { opacity: 0.55, transform: "translate(0.7, 0.85)" }),
        waPath("url(#wa14)", { stroke: "#b8b8b8", width: 0.7, join: "round", paintOrder: "stroke fill" }),
      ],
    },
    // DOC Window group icons (measured from reference View > Window group capture).
    "doc-window-new": {
      layers: [
        shape("M5 7H20V19.5H5Z", PAL, INK, 1.4),
        fill("M5 7H20V10H5Z", MUTED),
        ink2("M6.5 3.5V10.5 M3 7H10", GREEN, 1.8),
      ],
    },
    "doc-window-arrange": {
      layers: [
        shape("M4 4H20V10.5H4Z", PAL, INK, 1.4),
        fill("M4 4H20V6.5H4Z", BLUE),
        shape("M4 13.5H20V20H4Z", PAL, INK, 1.4),
        fill("M4 13.5H20V16H4Z", BLUE),
      ],
    },
    "doc-window-cascade": {
      layers: [
        shape("M4 4H14.5V12.5H4Z", PAL, INK, 1.3),
        fill("M4 4H14.5V6.5H4Z", MUTED),
        shape("M9.5 11H20V19.5H9.5Z", PAL, INK, 1.4),
        fill("M9.5 11H20V13.5H9.5Z", BLUE),
      ],
    },
    "doc-window-split": {
      layers: [
        shape("M4 4.5H20V19.5H4Z", PAL, INK, 1.4),
        fill("M4 4.5H20V7.5H4Z", BLUE),
        ink2("M4.5 12H7.5 M9.5 12H14.5 M16.5 12H19.5", BLUE, 1.6),
      ],
    },
    // PDF Spreadsheet Split (4-pane 2x2) & Remove Split icons (PD-1141, matched 1:1 from reference captures).
    "pdf-spreadsheet-split": {
      layers: [
        shape("M4 4.5H20V19.5H4Z", PAL, INK, 1.4),
        fill("M4 4.5H20V7.5H4Z", BLUE),
        ink2("M4.5 13.5H19.5 M12 7.5V19.5", BLUE, 1.5),
        fill("M10.8 12.3H13.2V14.7H10.8Z", BLUE),
      ],
    },
    "pdf-remove-split": {
      layers: [
        shape("M4 4.5H20V19.5H4Z", PAL, INK, 1.4),
        fill("M4 4.5H20V7.5H4Z", MUTED),
        ink("M7.5 11H16.5 M7.5 14H16.5 M7.5 17H13.5", 1.3),
      ],
    },
    "doc-window-side-by-side": {
      layers: [
        shape("M3 5H10.5V19H3Z", PAL, INK, 1.4),
        shape("M13.5 5H21V19H13.5Z", PAL, INK, 1.4),
        ink("M5 9H8.5 M5 12H8.5 M5 15H7.5 M15.5 9H19 M15.5 12H19 M15.5 15H18", 1.2),
      ],
    },
    "doc-window-sync-scroll": {
      layers: [
        shape("M3 5.5H10V18.5H3Z", PAL, INK, 1.4),
        shape("M11.5 5.5H16.5V18.5H11.5Z", PAL, INK, 1.4),
        ink2("M19.5 4.5V19.5 M17.5 6.8L19.5 4.5L21.5 6.8 M17.5 17.2L19.5 19.5L21.5 17.2", BLUE, 1.5),
      ],
    },
    "doc-window-reset-pos": {
      layers: [
        shape("M3.5 9H10.5V19.5H3.5Z", PAL, INK, 1.4),
        shape("M13.5 9H20.5V19.5H13.5Z", PAL, INK, 1.4),
        ink2("M15 6.5A5.5 4.5 0 0 0 6.5 6.5 M6.5 4V6.8H9.3", BLUE, 1.5),
      ],
    },
    "doc-window-switch": {
      layers: [
        shape("M4 4.5H15V13.5H4Z", PAL, INK, 1.3),
        fill("M4 4.5H15V7H4Z", MUTED),
        shape("M9 10.5H20V19.5H9Z", PAL, INK, 1.4),
        fill("M9 10.5H20V13H9Z", BLUE),
        ink2("M6 14.5C5 17 6.5 18.5 8.5 18.5 M7.2 16.8L8.8 18.5L7.1 20.1", BLUE, 1.5),
      ],
    },
    // DOC Design tab Document Formatting icons (measured from reference Design > Document Formatting capture).
    "doc-themes": {
      layers: [
        shape("M4 3.5H20V20.5H4Z", PAL, NAVY, 1.4),
        ink("M7 13.5L9.3 7.5L11.6 13.5 M7.8 11.7H10.8", 1.4),
        ink("M16.5 10.5C16.5 9.4 15.6 8.8 14.6 9C13.8 9.2 13.3 9.9 13.3 11.2C13.3 12.6 14.1 13.5 15.2 13.5C15.9 13.5 16.5 13 16.5 12.2V13.5", 1.35),
        fill("M6 16H9V18.5H6Z", BLUE),
        fill("M9.5 16H12.5V18.5H9.5Z", ORANGE),
        fill("M13 16H15.5V18.5H13Z", GREEN),
        fill("M16 16H18V18.5H16Z", YELLOW),
      ],
    },
    "doc-colors": {
      layers: [
        fill("M4 4H12V12H4Z", "#44546a"),
        fill("M12 4H20V12H12Z", "#d9d9d9"),
        fill("M4 12H12V20H4Z", BLUE),
        fill("M12 12H20V20H12Z", ORANGE),
        ink("M4 4H20V20H4Z", 1.2),
      ],
    },
    "doc-fonts": {
      layers: [
        shape("M4 4H20V20H4Z", PAL, INK, 1.3),
        ink("M8 16.5L12 7L16 16.5 M9.3 13.6H14.7", 1.6),
      ],
    },
    "doc-para-spacing": {
      layers: [
        ink("M4 6H14 M4 10H11 M4 14H10 M4 18H9", 1.5),
        ink2("M19.5 7.5L14.5 15.5L12.5 17.5", BLUE, 1.7),
        fill("M12 16.5C12 15.5 13.2 15 14 15.8C14.7 16.5 14.2 18.2 12.2 18.5C12.1 17.8 12 17.1 12 16.5Z", BLUE),
      ],
    },
    "doc-effects": {
      layers: [
        shape("M4 4H20V20H4Z", PAL, INK, 1.3),
        shape(circle(12, 12, 5.5), "#6cb4ee", BLUE, 1.3),
      ],
    },
    "doc-set-default": {
      layers: [
        shape(circle(12, 12, 8.5), PAL, GREEN, 1.6),
        ink2("M8 12.2L10.8 15L16.2 9.2", GREEN, 1.8),
      ],
    },
    // DOC Review tab Reviewing Pane & Restrict Editing icons (measured from reference Review tab capture).
    "doc-review-pane": {
      layers: [
        shape("M3.5 4.5H20.5V19.5H3.5Z", PAL, INK, 1.4),
        ink("M3.5 8.5H20.5 M10 8.5V19.5", 1.3),
        ink2("M6.5 14H15 M12.5 11.5L15 14L12.5 16.5", BLUE, 1.5),
      ],
    },
    "doc-restrict-edit": {
      layers: [
        shape("M4.5 3.5H14.5L17.5 6.5V19.5H4.5Z", PAL, INK, 1.35),
        shape("M13 13H20.5V20.5H13Z", "#fef3c7", ORANGE, 1.4),
        ink2("M14.7 13V11A2.1 2.1 0 0 1 18.8 11V13", ORANGE, 1.4),
      ],
    },
    // DOC Options > Display formatting mark glyphs (measured from reference Display options capture).
    "opt-mark-tab": {
      layers: [ink("M4 12H19 M15.5 8.5L19 12L15.5 15.5", 1.6)],
    },
    "opt-mark-space": {
      layers: [
        fill(circle(7, 12, 1.5), INK),
        fill(circle(12, 12, 1.5), INK),
        fill(circle(17, 12, 1.5), INK),
      ],
    },
    "opt-mark-pilcrow": {
      layers: [
        ink("M13 5V19 M16.5 5V19 M13 5H9.5A3.2 3.2 0 0 0 9.5 11.4H13 M16.5 5H18.5", 1.5),
      ],
    },
    "opt-mark-hidden": {
      layers: [
        ink(circle(6.2, 13.2, 2.0), 1.3),
        ink("M8.2 11.2V15.3 M10.5 7.5V15.3", 1.3),
        ink(circle(12.5, 13.2, 2.0), 1.3),
        ink("M19.4 11.7A2.1 2.1 0 1 0 19.4 14.7", 1.3),
        ink("M4.2 18.2H6.4 M8.8 18.2H11 M13.4 18.2H15.6 M18 18.2H20.2", 1.3),
      ],
    },
    "opt-mark-hyphen": {
      layers: [ink("M5.5 11H18.5V15.5", 1.7)],
    },
    "opt-mark-anchor": {
      layers: [
        ink2(circle(12, 6.2, 1.8), BLUE, 1.5),
        ink2("M12 8V18.5 M8.5 11H15.5 M6.5 14.5A5.5 4.2 0 0 0 17.5 14.5", BLUE, 1.5),
      ],
    },
    "opt-mark-break": {
      layers: [ink("M6 6H12V18 M12 18L16 14 M18 6V18", 1.5)],
    },
    // DOC options add-ins intro pictogram (PD-1171): a folded-corner list sheet with an orange gear badge.
    "opt-addins": {
      layers: [
        { d: "M1.6 1.4h12.9l4.5 4.5v15q0 1.2-1.2 1.2H1.6q-1.2 0-1.2-1.2V2.6q0-1.2 1.2-1.2z", fill: PAL, stroke: INK, width: 1.4, join: "round" },
        { d: "M14.5 1.4v3.4q0 1.1 1.1 1.1h3.4", fill: "none", stroke: INK, width: 1.4, join: "round" },
        { d: "M2.7 5h1.9v1.9H2.7z M6.1 5.95h5.4 M2.7 9.1h1.9v1.9H2.7z M6.1 10.05h5.4 M2.7 13.2h1.9v1.9H2.7z M6.1 14.15h4.2", fill: "none", stroke: INK, width: 1.15, cap: "round", join: "round" },
        fill(circle(17.4, 17.4, 5.3), PAL),
        fill(`${circle(17.4, 17.4, 3.63)}${circle(21.62, 17.4, 1.78)}${circle(20.38, 20.38, 1.78)}${circle(17.4, 21.62, 1.78)}${circle(14.42, 20.38, 1.78)}${circle(13.18, 17.4, 1.78)}${circle(14.42, 14.42, 1.78)}${circle(17.4, 13.18, 1.78)}${circle(20.38, 14.42, 1.78)}`, ORANGE),
        fill(circle(17.4, 17.4, 2.14), PAL),
      ],
    },
    // SHEET·SLIDE options add-ins store pictogram (PD-1171): a list document with a blue gear badge.
    "office-addins": {
      layers: [
        { d: "M4.6 2h10.8q1.2 0 1.2 1.2v16.6q0 1.2-1.2 1.2H4.6q-1.2 0-1.2-1.2V3.2Q3.4 2 4.6 2z", fill: PAL, stroke: INK, width: 1.4, join: "round" },
        { d: "M5.7 5.5h1.9v1.9H5.7z M9.1 6.45h4.3 M5.7 9.6h1.9v1.9H5.7z M9.1 10.55h4.3 M5.7 13.7h1.9v1.9H5.7z M9.1 14.65h3.4", fill: "none", stroke: INK, width: 1.15, cap: "round", join: "round" },
        fill(`${circle(17, 17.4, 3.3)}${circle(20.75, 17.4, 1.6)}${circle(19.65, 20.05, 1.6)}${circle(17, 21.15, 1.6)}${circle(14.35, 20.05, 1.6)}${circle(13.25, 17.4, 1.6)}${circle(14.35, 14.75, 1.6)}${circle(17, 13.65, 1.6)}${circle(19.65, 14.75, 1.6)}`, BLUE),
        fill(circle(17, 17.4, 1.95), PAL),
      ],
    },
    // DOC Options > Trust Center shield icon (measured from reference Trust Center capture).
    "opt-trust-shield": {
      layers: [
        shape("M12 3.5L19 6.5V12C19 16.2 15.8 19.4 12 20.8C8.2 19.4 5 16.2 5 12V6.5Z", PAL, ORANGE, 1.6),
        ink2("M9 12.2L11.2 14.4L15.4 9.8", ORANGE, 1.6),
      ],
    },
    // SHEET/SLIDE Options > Customize Ribbon header icon and tree [+] / [-] glyphs
    // (measured 1:1 from Korean desktop spreadsheet and presentation Customize Ribbon captures, PD-1148).
    "opt-ribbon-custom": {
      layers: [
        shape("M4.5 3.5H14.5L18.5 7.5V18.5H4.5Z", PAL, INK, 1.4),
        ink("M14 3.5V8H18.5 M7.5 9.5H15.5 M7.5 12.5H12", 1.3),
        shape("M12.5 12.5H20.5V20.5H12.5Z", SKY, BLUE, 1.4),
        ink2("M14.5 12.5V15.5H18.5V12.5 M14.8 18.2H18.2", BLUE, 1.2),
      ],
    },
    "opt-tree-expand": {
      layers: [
        shape("M5 5H19V19H5Z", PAL, MUTED, 1.5),
        ink("M8.5 12H15.5 M12 8.5V15.5", 1.6),
      ],
    },
    "opt-tree-collapse": {
      layers: [
        shape("M5 5H19V19H5Z", PAL, MUTED, 1.5),
        ink("M8.5 12H15.5", 1.6),
      ],
    },
  });

  // PD-1174: SHEET quick analysis tile pictograms and the chart kinds they name. The shapes follow the
  // reference quick analysis galleries (grid cells with bars, colour scale, icons, calendar, duplicate and
  // unique cells, eraser, totals grid with a formula badge, pivot table, sparklines, one pictogram per chart
  // kind). Colours and 1.6px round strokes reuse the shared two-tone icon palette so dark mode remaps them.
  const QA_GRID_BOX = "M5 4.5H19A1.5 1.5 0 0 1 20.5 6V18A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5Z";
  const QA_GRID_LINES = "M3.5 9.5h17M3.5 14.5h17M9.2 4.5v15M14.8 4.5v15";
  const QA_SUM_GRID = "M5 3.5H16A1.5 1.5 0 0 1 17.5 5V16A1.5 1.5 0 0 1 16 17.5H5A1.5 1.5 0 0 1 3.5 16V5A1.5 1.5 0 0 1 5 3.5Z";
  const QA_SUM_GRID_LINES = "M3.5 9.5h14M3.5 13.5h14M8.2 3.5v14M12.8 3.5v14";
  const QA_SUM_BADGE = "M14.2 12.6H19A1.6 1.6 0 0 1 20.6 14.2V19A1.6 1.6 0 0 1 19 20.6H14.2A1.6 1.6 0 0 1 12.6 19V14.2A1.6 1.6 0 0 1 14.2 12.6Z";
  const QA_AXIS = "M4.5 4.5V19.5H20";
  const QA_SPARK_FRAME = "M5 4V20M5 5.5H19.5M5 18.5H19.5";
  const QA_CAL_BODY = "M5.8 5.5H18.2A1.8 1.8 0 0 1 20 7.3V18.2A1.8 1.8 0 0 1 18.2 20H5.8A1.8 1.8 0 0 1 4 18.2V7.3A1.8 1.8 0 0 1 5.8 5.5Z";
  const QA_CAL_HEAD = "M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5";
  // Totals share one 3x3 grid (bottom row highlighted) and a bottom-right formula badge.
  const qaSumIcon = (glyph) => ({
    layers: [
      shape(QA_SUM_GRID, "#F1F5F9", "#2B303A", 1.6),
      shape("M4.1 14.1H16.9V17H4.1Z", "#DCE8FA", "#185ABD", 1),
      ink2(QA_SUM_GRID_LINES, "#2B303A", 1.2),
      shape(QA_SUM_BADGE, "#F1F5F9", "#2B303A", 1.6),
      ...glyph,
    ],
  });
  Object.assign(COLOR_ICONS, {
    "quick-data-bars": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_GRID_LINES, "#2B303A", 1.3),
        fill("M4.7 5.9H8.6V8.1H4.7Z", "#185ABD"),
        fill("M4.7 10.9H13.8V13.1H4.7Z", "#185ABD"),
        fill("M4.7 15.9H17.1V18.1H4.7Z", "#185ABD"),
      ],
    },
    "quick-color-scale": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        shape("M4.9 5.5H19.1V8.5H4.9Z", "#DCE8FA", "#185ABD", 1.2),
        shape("M4.9 10H19.1V13H4.9Z", "#D8F0E3", "#107C41", 1.2),
        shape("M4.9 14.5H19.1V17.5H4.9Z", "#FCE2DB", "#C43E1C", 1.2),
      ],
    },
    "quick-icon-set": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_GRID_LINES, "#2B303A", 1.3),
        fill("M5.9 8.2L7.4 5.6L8.9 8.2Z", "#107C41"),
        fill("M11 13L12.6 11L14.2 13L12.6 15Z", "#C27803"),
        fill("M15.6 15.6H18.6L17.1 18.3Z", "#C82333"),
      ],
    },
    "quick-date-month": {
      layers: [
        shape(QA_CAL_BODY, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_CAL_HEAD, "#185ABD", 1.6),
        ink2("M8.2 12.7L6.2 14.9L8.2 17.1", "#185ABD", 1.8),
        shape("M10 12.3H12.4V13.8H10Z", "#DCE8FA", "#185ABD", 1.1),
        shape("M12.8 12.3H15.2V13.8H12.8Z", "#DCE8FA", "#185ABD", 1.1),
        shape("M15.6 12.3H18V13.8H15.6Z", "#DCE8FA", "#185ABD", 1.1),
        shape("M10 14.9H12.4V16.4H10Z", "#DCE8FA", "#185ABD", 1.1),
        shape("M12.8 14.9H15.2V16.4H12.8Z", "#DCE8FA", "#185ABD", 1.1),
        shape("M15.6 14.9H18V16.4H15.6Z", "#DCE8FA", "#185ABD", 1.1),
      ],
    },
    "quick-date-week": {
      layers: [
        shape(QA_CAL_BODY, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_CAL_HEAD, "#185ABD", 1.6),
        ink2("M8.2 12.7L6.2 14.9L8.2 17.1", "#185ABD", 1.8),
        shape("M9.8 13.4H11.8V16.4H9.8Z", "#D8F0E3", "#107C41", 1.2),
        shape("M12.1 13.4H14.1V16.4H12.1Z", "#D8F0E3", "#107C41", 1.2),
        shape("M14.4 13.4H16.4V16.4H14.4Z", "#D8F0E3", "#107C41", 1.2),
        shape("M16.7 13.4H18.7V16.4H16.7Z", "#D8F0E3", "#107C41", 1.2),
      ],
    },
    "quick-dup-values": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_GRID_LINES, "#2B303A", 1.3),
        shape("M4.3 5.3H8.4V8.7H4.3Z", "#FEF0C7", "#C27803", 1.3),
        shape("M15.6 15.3H19.7V18.7H15.6Z", "#FEF0C7", "#C27803", 1.3),
      ],
    },
    "quick-unique-values": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_GRID_LINES, "#2B303A", 1.3),
        shape("M10 10.3H14V13.7H10Z", "#D8F0E3", "#107C41", 1.3),
      ],
    },
    "quick-clear-format": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        ink2(QA_GRID_LINES, "#2B303A", 1.3),
        shape("M12.6 16.3L16.5 12.4L20.5 16.4L16.6 20.3Z", "#FADCE0", "#C82333", 1.5),
        ink2("M14.2 14.7L18.1 18.6", "#C82333", 1.3),
      ],
    },
    "quick-sum": qaSumIcon([ink2("M18.6 14.4H14.6L16.6 16.4L14.6 18.4H18.6", "#2B303A", 1.6)]),
    "quick-average": qaSumIcon([
      ink2("M15.1 15.7L18.1 19.2", "#2B303A", 1.5),
      ink2("M18.1 15.7L15.1 19.2", "#2B303A", 1.5),
      ink2("M14.9 14.5H18.3", "#2B303A", 1.5),
    ]),
    "quick-count": qaSumIcon([ink2("M16.1 14.7L15.4 19.3M18.3 14.7L17.6 19.3M14.6 16.4H19.1M14.4 17.8H18.9", "#2B303A", 1.35)]),
    "quick-percent": qaSumIcon([
      ink2("M18.5 14.8L15.1 19.4", "#2B303A", 1.4),
      ink2(circle(15.9, 16.4, 1.05), "#2B303A", 1.2),
      ink2(circle(18, 18.1, 1.05), "#2B303A", 1.2),
    ]),
    "quick-cumulative": qaSumIcon([
      ink2("M14.3 18.8L15.9 16.6L17.2 17.8L18.9 14.8", "#2B303A", 1.5),
      ink2("M17.7 14.9L18.9 14.8L19 16", "#2B303A", 1.4),
    ]),
    "quick-pivot-table": {
      layers: [
        shape(QA_GRID_BOX, "#F1F5F9", "#2B303A", 1.6),
        fill("M4.5 5.3H6.6V18.7H4.5Z", "#2B303A"),
        fill("M4.5 5.3H19.5V7.3H4.5Z", "#2B303A"),
        ink2("M8.6 15.6C10.9 15.6 11.7 13.9 12.6 12.5C13.3 11.4 14.4 10.6 16.1 10.5", "#185ABD", 1.6),
        ink2("M14.8 9.4L16.2 10.5L15.2 12", "#185ABD", 1.6),
        ink2("M15.6 13.6C14.2 13.8 13.3 14.6 12.4 15.8C11.7 16.9 10.6 17.6 9 17.7", "#185ABD", 1.6),
        ink2("M10.4 18.9L9 17.7L10 16.2", "#185ABD", 1.6),
      ],
    },
    "quick-sparkline-line": {
      layers: [
        ink2(QA_SPARK_FRAME, "#2B303A", 1.5),
        ink2("M6.8 15.6L9.6 10.4L12.2 13.8L15 8.6L18.2 11.6", "#185ABD", 1.9),
      ],
    },
    "quick-sparkline-column": {
      layers: [
        ink2(QA_SPARK_FRAME, "#2B303A", 1.5),
        shape("M7 11.5H9V17.5H7Z", "#DCE8FA", "#185ABD", 1.3),
        shape("M11 8H13V17.5H11Z", "#DCE8FA", "#185ABD", 1.3),
        shape("M15 10H17V17.5H15Z", "#DCE8FA", "#185ABD", 1.3),
      ],
    },
    "quick-sparkline-winloss": {
      layers: [
        ink2(QA_SPARK_FRAME, "#2B303A", 1.5),
        fill("M7 8.4H9.2V10.6H7Z", "#185ABD"),
        fill("M11 9.8H13.2V12H11Z", "#185ABD"),
        fill("M15 7.4H17.2V9.6H15Z", "#185ABD"),
        shape("M9 13.8H11.2V16H9Z", "#F1F5F9", "#2B303A", 1.3),
        shape("M13 12.8H15.2V15H13Z", "#F1F5F9", "#2B303A", 1.3),
      ],
    },
    "quick-chart-column": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        shape("M6 12H8.4V19H6Z", "#DCE8FA", "#185ABD", 1.5),
        shape("M10.2 6.5H12.6V19H10.2Z", "#D8F0E3", "#107C41", 1.5),
        shape("M14.4 9.5H16.8V19H14.4Z", "#FCE2DB", "#C43E1C", 1.5),
      ],
    },
    "quick-chart-bar": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        shape("M6 6.5H16.5V9H6Z", "#D8F0E3", "#107C41", 1.5),
        shape("M6 11H12.8V13.5H6Z", "#DCE8FA", "#185ABD", 1.5),
        shape("M6 15.5H18.4V18H6Z", "#FCE2DB", "#C43E1C", 1.5),
      ],
    },
    "quick-chart-scatter": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        fill(circle(7.2, 14.9, 1.5), "#185ABD"),
        fill(circle(10.4, 10.2, 1.5), "#107C41"),
        fill(circle(13.6, 14.2, 1.5), "#C43E1C"),
        fill(circle(16.4, 7.6, 1.5), "#185ABD"),
        fill(circle(8.8, 17.4, 1.15), "#C27803"),
        fill(circle(17.2, 12.9, 1.15), "#107C41"),
      ],
    },
    "quick-chart-line": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        ink2("M6.2 16.8L9.6 12.6L13.2 15.2L17.8 10.8", "#107C41", 1.5),
        ink2("M6.2 13.4L9.6 8.8L13.2 11.6L17.8 6.8", "#185ABD", 1.9),
        fill(circle(6.2, 13.4, 1.25), "#185ABD"),
        fill(circle(9.6, 8.8, 1.25), "#185ABD"),
        fill(circle(13.2, 11.6, 1.25), "#185ABD"),
        fill(circle(17.8, 6.8, 1.25), "#185ABD"),
      ],
    },
    "quick-chart-pie": {
      layers: [
        shape("M11.3 12.3V4.9A7.4 7.4 0 1 0 18.7 12.3Z", "#F1F5F9", "#2B303A", 1.6),
        shape("M12.4 11.6L12.4 4.2A7.4 7.4 0 0 1 19.8 11.6Z", "#FCE2DB", "#C43E1C", 1.6),
      ],
    },
    "quick-chart-stacked-column": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        shape("M6 13H8.8V19H6Z", "#DCE8FA", "#185ABD", 1.4),
        shape("M6 8.5H8.8V13H6Z", "#D8F0E3", "#107C41", 1.4),
        shape("M10.4 14.5H13.2V19H10.4Z", "#D8F0E3", "#107C41", 1.4),
        shape("M10.4 6.5H13.2V14.5H10.4Z", "#FCE2DB", "#C43E1C", 1.4),
        shape("M14.8 15.5H17.6V19H14.8Z", "#FCE2DB", "#C43E1C", 1.4),
        shape("M14.8 10H17.6V15.5H14.8Z", "#DCE8FA", "#185ABD", 1.4),
      ],
    },
    "quick-chart-stacked-bar": {
      layers: [
        ink2(QA_AXIS, "#2B303A", 1.6),
        shape("M5.5 6H11.5V8.6H5.5Z", "#D8F0E3", "#107C41", 1.4),
        shape("M11.5 6H18V8.6H11.5Z", "#DCE8FA", "#185ABD", 1.4),
        shape("M5.5 10.2H10V12.8H5.5Z", "#DCE8FA", "#185ABD", 1.4),
        shape("M10 10.2H18.5V12.8H10Z", "#FCE2DB", "#C43E1C", 1.4),
        shape("M5.5 14.4H12V17H5.5Z", "#FCE2DB", "#C43E1C", 1.4),
        shape("M12 14.4H16.5V17H12Z", "#D8F0E3", "#107C41", 1.4),
      ],
    },
  });

  // Ribbon drawings measured from the reference app's rendered icons: the multi-layer shapes below keep
  // their own stroke/fill palette and replace the generic single-colour office glyphs on the top toolbar.
  const MANUAL_COLOR_ICONS = Object.freeze({ ...COLOR_ICONS });
  // Reference ribbon overrides: serif T strikethrough, subscript/superscript with a red 1, five-line
  // horizontal alignment and three-line vertical alignment strips, sheet grid cells and number-format glyphs.
  const RIBBON_STRIKE = { layers: [ink("M6 7H18 M6 7V8.6 M18 7V8.6 M12 7V18.2 M9 18.2H15", 1.6), ink("M4.5 12H19.5", 1.7)] };
  const RIBBON_SUB = { layers: [ink("M3.5 5L11.5 16 M11.5 5L3.5 16", 1.6), ink2("M16.5 14.5V19 M15.2 15.7L16.5 14.5", RED, 1.5)] };
  const RIBBON_SUP = { layers: [ink("M3.5 8L11.5 19 M11.5 8L3.5 19", 1.6), ink2("M16.5 4V8.5 M15.2 5.2L16.5 4", RED, 1.5)] };
  const SHEET_GRID = "M3.5 5H15.5V17.5H3.5Z M7.5 5V17.5 M11.5 5V17.5 M3.5 9.1H15.5 M3.5 13.3H15.5";
  const RIBBON_OVERRIDES = {
    strikethrough: RIBBON_STRIKE,
    "sheet-strike": RIBBON_STRIKE,
    subscript: RIBBON_SUB,
    "sheet-sub": RIBBON_SUB,
    superscript: RIBBON_SUP,
    "sheet-sup": RIBBON_SUP,
    "align-left": { layers: [ink("M3 4H21 M3 8H14.3 M3 12H18.3 M3 16H10.3 M3 20H17", 1.5)] },
    "align-center": { layers: [ink("M3 4H21 M5.85 8H18.15 M4.35 12H19.65 M7.85 16H16.15 M5.5 20H18.5", 1.5)] },
    "align-right": { layers: [ink("M3 4H21 M9.7 8H21 M5.7 12H21 M13.7 16H21 M7 20H21", 1.5)] },
    "align-justify": { layers: [ink("M3 4H21 M3 8H21 M3 12H21 M3 16H21 M3 20H21", 1.5)] },
    "valign-top": { layers: [ink("M3 3.5H21 M3 7.5H21 M3 11.5H21", 1.5)] },
    "valign-middle": { layers: [ink("M3 8H21 M3 12H21 M3 16H21", 1.5)] },
    "valign-bottom": { layers: [ink("M3 12.5H21 M3 16.5H21 M3 20.5H21", 1.5)] },
    "cell-insert": { layers: [ink(SHEET_GRID, 1.4), { d: "M7.5 9.1H11.5V13.3H7.5Z", fill: GREEN, opacity: 0.38 }, ink2("M7.5 9.1H11.5V13.3H7.5Z", GREEN_L, 1.2), ink2("M18.5 7.5V15.5 M14.5 11.5H22.5", GREEN_L, 1.7)] },
    "cell-delete": { layers: [ink(SHEET_GRID, 1.4), { d: "M7.5 9.1H11.5V13.3H7.5Z", fill: RED, opacity: 0.32 }, ink2("M7.5 9.1H11.5V13.3H7.5Z", RED, 1.2), ink2("M16.8 8.8L21.2 13.2 M21.2 8.8L16.8 13.2", RED, 1.7)] },
    "cell-format-home": { layers: [ink("M4 4.5H19.5V19.5H4V4.5Z", 1.4), ink("M4 9.2H19.5 M4 14.2H19.5 M9.2 4.5V19.5 M14.5 4.5V19.5", 1.3), { d: "M9.2 9.2H14.5V14.2H9.2Z", fill: GREEN, opacity: 0.38 }, ink2("M9.2 9.2H14.5V14.2H9.2Z", GREEN_L, 1.2)] },
    "sheet-clear-format": { layers: [ink2("M6.5 5.5H17.5 M6.5 5.5V7 M17.5 5.5V7 M12 5.5V18.5 M9 18.5H15", MUTED, 1.6)] },
    "fill-color": { layers: [shape("M7.4 4.6L15.2 11.2L10.8 16.6L3.8 10.6Z", PAL, INK, 1.5), ink("M15.2 11.2C16.7 12.4 16.6 15.1 15.2 16.9", 1.5), fill("M0 19H24V24.3H0Z", YELLOW)] },
    "sheet-orientation": { layers: [ink("M4 4.5H14 M4 8H10 M4 11.5H14 M4 15H10 M4 18.5H14", 1.5), ink2("M18.5 4.5V19.5 M16.2 6.8L18.5 4.5L20.8 6.8 M16.2 17.2L18.5 19.5L20.8 17.2", BLUE, 1.5)] },
    "sheet-row-fit": { layers: [ink("M9 5H20 M9 9.5H20 M9 14H20 M9 18.5H20", 1.5), ink2("M4.5 4.5V19.5 M2.6 6.4L4.5 4.5L6.4 6.4 M2.6 17.6L4.5 19.5L6.4 17.6", BLUE, 1.5)] },
    "sheet-col-fit": { layers: [ink("M5 5V18.5 M19 5V18.5 M3.5 21H20.5", 1.5), ink2("M7.5 11.5H16.5 M9.5 9.3L7.5 11.5L9.5 13.7 M14.5 9.3L16.5 11.5L14.5 13.7", BLUE, 1.5)] },
    "sheet-shrink-fit": { layers: [ink("M5 5H19Q20.5 5 20.5 6.5V17.5Q20.5 19 19 19H5Q3.5 19 3.5 17.5V6.5Q3.5 5 5 5Z", 1.5), ink("M7.5 9H16.5 M7.5 12H14 M7.5 15H16.5", 1.5)] },
    "merge-cells": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9H19.5 M4.5 15H19.5 M9.3 4.5V19.5 M14.7 4.5V19.5", 1.4), fill("M5.5 10H18.5V14H5.5Z", NAVY), ink2("M5.5 10H18.5V14H5.5Z", BLUE_L, 1.1)] },
    "conditional-format": { layers: [
      { d: "M4.5 3.5H19.5V20.5H4.5Z M4.5 9.17H19.5 M4.5 14.83H19.5 M12 3.5V20.5", fill: "none", stroke: INK, width: 1.3, cap: "round", join: "round" },
      fill("M4.5 3.5H12V9.17H4.5Z", GREEN),
      fill("M4.5 9.17H12V14.83H4.5Z", ORANGE),
      fill("M4.5 14.83H12V20.5H4.5Z", RED),
      fill("M6.6 5.8H9.9V6.9H6.6Z M6.6 11.45H9.9V12.55H6.6Z M6.6 17.1H9.9V18.2H6.6Z", "#ffffff"),
    ] },
    currency: { layers: [
      shape("M3.5 5H18V12.5H3.5Z", PAL, INK, 1.4),
      ink2(circle(8.5, 8.8, 2.1), INK, 1.2),
      ink2("M12 8.5a4 2.3 0 1 0 8 0a4 2.3 0 1 0 -8 0 M12 8.5V18.5C12 19.8 13.8 20.8 16 20.8C18.2 20.8 20 19.8 20 18.5V8.5 M12 12.2C12 13.5 13.8 14.5 16 14.5C18.2 14.5 20 13.5 20 12.2 M12 15.8C12 17.1 13.8 18.1 16 18.1C18.2 18.1 20 17.1 20 15.8", ORANGE, 1.5),
    ] },
    percent: { layers: [ink2(circle(8, 8, 2.6), INK, 1.6), ink2(circle(16, 16, 2.6), INK, 1.6), ink2("M18.5 5.5L5.5 18.5", INK, 1.7)] },
    "decimal-comma": { layers: [fill("M13.6 7.5C15.8 7.5 17.2 9.1 17.2 11.4C17.2 14.5 15.2 17.1 12.4 18.5L11.7 17.4C13.4 16.6 14.5 15.3 14.9 13.8C14.4 14.2 13.8 14.5 13 14.5C11.2 14.5 9.9 13.1 9.9 11.2C9.9 9.1 11.4 7.5 13.6 7.5Z", INK)] },
    "decimal-up": { layers: [ink2("M4.5 18.4H4.6 M8 13.2H10.6Q11.4 13.2 11.4 14V18Q11.4 18.8 10.6 18.8H8Q7.2 18.8 7.2 18V14Q7.2 13.2 8 13.2Z M13.5 13.2H16.1Q16.9 13.2 16.9 14V18Q16.9 18.8 16.1 18.8H13.5Q12.7 18.8 12.7 18V14Q12.7 13.2 13.5 13.2Z", INK, 1.4), ink2("M9 5H17 M14.3 2.6L17 5L14.3 7.4", BLUE, 1.6)] },
    "decimal-down": { layers: [ink2("M4.5 18.4H4.6 M8 13.2H10.6Q11.4 13.2 11.4 14V18Q11.4 18.8 10.6 18.8H8Q7.2 18.8 7.2 18V14Q7.2 13.2 8 13.2Z M13.5 13.2H16.1Q16.9 13.2 16.9 14V18Q16.9 18.8 16.1 18.8H13.5Q12.7 18.8 12.7 18V14Q12.7 13.2 13.5 13.2Z", INK, 1.4), ink2("M17 5H9 M11.7 2.6L9 5L11.7 7.4", BLUE, 1.6)] },
  };

  // Raw DEFLATE decoder for the embedded DOC/SHEET source-path payloads (stored, fixed and dynamic blocks).
  const INFLATE_LB = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const INFLATE_LE = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const INFLATE_DB = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const INFLATE_DE = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  let INFLATE_FIXED_LIT = null;
  let INFLATE_FIXED_DIST = null;

  // Canonical Huffman table with an `Int32Array` lookup indexed by the next `max` stream bits:
  // entry = (code length << 16) | symbol. One peek and shift per symbol instead of a Map lookup
  // per bit.
  function inflateHuffTable(lens) {
    let max = 0;
    for (const l of lens) if (l > max) max = l;
    const bl = new Int32Array(max + 1), next = new Int32Array(max + 1);
    for (const l of lens) if (l) bl[l]++;
    let code = 0;
    for (let b = 1; b <= max; b++) { code = (code + bl[b - 1]) << 1; next[b] = code; }
    const size = 1 << max;
    const table = new Int32Array(size);
    for (let i = 0; i < lens.length; i++) {
      const l = lens[i];
      if (!l) continue;
      let c = next[l]++, rev = 0;
      for (let k = 0; k < l; k++) { rev = (rev << 1) | (c & 1); c >>>= 1; }
      const entry = (l << 16) | i;
      for (let idx = rev; idx < size; idx += 1 << l) table[idx] = entry;
    }
    return { max, mask: size - 1, table };
  }

  function inflateRaw(bytes) {
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const loadByte = () => (pos < bytes.length ? bytes[pos++] : 0);
    const bits = (n) => {
      while (bitCnt < n) { bitBuf |= loadByte() << bitCnt; bitCnt += 8; }
      const v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n; bitCnt -= n;
      return v;
    };
    const readByte = () => {
      if (bitCnt >= 8) { const b = bitBuf & 255; bitBuf >>>= 8; bitCnt -= 8; return b; }
      return loadByte();
    };
    const decode = (h) => {
      while (bitCnt < h.max) { bitBuf |= loadByte() << bitCnt; bitCnt += 8; }
      const entry = h.table[bitBuf & h.mask];
      if (!entry) throw new Error("bad huffman code");
      const len = entry >>> 16;
      bitBuf >>>= len; bitCnt -= len;
      return entry & 0xffff;
    };
    const out = []; let last = 0;
    while (!last) {
      last = bits(1); const type = bits(2);
      if (type === 0) {
        const drop = bitCnt & 7;
        bitBuf >>>= drop; bitCnt -= drop;
        const len = readByte() | (readByte() << 8);
        readByte(); readByte();
        for (let i = 0; i < len; i++) out.push(readByte());
        continue;
      }
      let lit, dist;
      if (type === 1) {
        if (!INFLATE_FIXED_LIT) {
          const ll = new Array(288);
          for (let i = 0; i < 288; i++) ll[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
          INFLATE_FIXED_LIT = inflateHuffTable(ll);
          INFLATE_FIXED_DIST = inflateHuffTable(new Array(32).fill(5));
        }
        lit = INFLATE_FIXED_LIT; dist = INFLATE_FIXED_DIST;
      } else if (type === 2) {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
        const cl = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) cl[order[i]] = bits(3);
        const clh = inflateHuffTable(cl), lens = [];
        while (lens.length < hlit + hdist) {
          const sym = decode(clh);
          if (sym < 16) lens.push(sym);
          else {
            const rep = sym === 16 ? bits(2) + 3 : sym === 17 ? bits(3) + 3 : bits(7) + 11;
            const val = sym === 16 ? lens[lens.length - 1] : 0;
            for (let i = 0; i < rep; i++) lens.push(val);
          }
        }
        lit = inflateHuffTable(lens.slice(0, hlit)); dist = inflateHuffTable(lens.slice(hlit, hlit + hdist));
      } else throw new Error("bad block type");
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const len = INFLATE_LB[sym - 257] + bits(INFLATE_LE[sym - 257]);
          const di = decode(dist);
          const d = INFLATE_DB[di] + bits(INFLATE_DE[di]);
          for (let i = 0; i < len; i++) out.push(out[out.length - d]);
        }
      }
    }
    return Uint8Array.from(out);
  }

  const SOURCE_B64 = [
    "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"
  ].join("");
  const SHEET_SOURCE_B64 = [
    // SHEET home
    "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",
    // SHEET insert
    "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",
    // SHEET layout
    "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",
    // SHEET formula
    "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",
    // SHEET data
    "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",
    // SHEET view
    "ZVZLjyQ1DP4rpTpnSuW8w5ESUiF6uVGHbfVhVjSwYtkdzSBWAvHf8SMPV6OZ7jjx64vt2P3P/DJ/c53fxcWGyW1+8SGsaXL4N2hiHpCWFDY3QVmC96WzLTAf111EmgAy8F/tmH2Q8Ia7pt8EnPAnt5PE+9nM74g15SXshXTykl1IhQ7qZ+wLI0RxVt7CYpHHptEPEnlJECs9UNC2itaFTvg2SLTraN0yNJjmyCAAgesnWA/wO32vO3g5DaTo+QRVmB+URlgqctIKtGo91uBTpnqA+5X6WtrdJrHWfEj6tpHPc14x3ue0uUklpya3OlbpfEwrpb/GtGu6x9wePbMtxpuKu8qGV6Hd8XP4mllW5kxwoJF1ybzbfQvpirsLfWOc/YVzgqFVIUWupKTGdP1fPjgVHER/DF7Lx0NdSOBPKempqKlrKR52cssox+xUVo+lKqVIJlSdeQGZBWO7O+uEXie68h+LVm6SW3U1C5ZU7MYLLCGHPNn6zHBP1cK6RKJOovxB9FQEzA1KL4gpWRYP3k5d2Mq9UhByd9wTmiPmWqUndC0cthqVo3gCmAbATADLCWBRekVMFeWonADmAZCsbvEEMCq9OADCKmZlra5wg6q5glDfO9vawLHjxnFa1VV7Tvnr8rZDrEDZwtb9CWfVqqvC6qttrx36E9agsEbGmk5Yk1ZN1V7SDtMJa1RYA2P1J6xeq3qFNVfbWTvMJ6xlYLWrNCyNFXeqrKGWOuhCA42VbTSsPIK6P8GaNdY8sHJlW3x/juvFTh5LWGiisC+kzWN5wUovOZc4lQk/O2RqBXSKSmsVQCIdXCVINTMoFgmorZe2HVpF0gVlwy6ZxkoW6DbFifOUadkjvtRkPR+FLseUeA/KanvIVh6xbdOakNitg7MEHmMqOyZ5ltBNMPl08XpfYBwQLnhCjYtZ2CKaGBLp4sXA5rvNHuEGxPaGZC2Db5KVtuHCDSlJX8Ji5K5FFwd6xJGXC2HBdathYpYkWDSExsBArYrhqOehp0aiQ8/XYY+LCQLNXoutVGjLg5C7Y3CAyLGgkidUa070QywsBXzEwDkZ5BgTZ4GGdEy50Gyd5FUlef4yu3gEpFEvmEhaGFyi2kZbvDLsJoiRa+McZDbFmj4a9F0cmgUYRpukjL8xZPixHAQu1WHH6IF/I7S7EEnXO+pl+V1mG3sYrApQjZgKIaCV7Cms1N4cDpQxEWOd866PWuwrvqBtzJWsUhO139EvDan3NbnK9EqLacYa3883M/+JP6Cv8y+v9/vf96eX58/3t9lcVwPGGme8CSjy7eWn7/DwdjPX+a+P969Pn7+8/vH8CY+iSSabYgAVwIA14Ax4A6T1/Y8/nJRenn+9P314vT//jscQDSQD2UAxdjUW3dmuc20eO4zbbdh5+/Tx5/vT229fvqKEdcZ65ez2738=",
    // SHEET chrome
    "fVhbix3HEf4rwz6Phq7qu9+Sg/EJGTtgyD5Y+EGYdSJYW0KSY0LIf8/3VXX3ObuGSOyZqZmq6rpf5j8PHx++evvwbdzKofkSt3SknENdV3+xxavUo+aL9COn1PFYZeHglkiPokdQaRcNR46lbSJH1QzUcIQYM+HUMp6DCYEoEUThKvnA1eGLpKOXcoeMU0rUxUzSNs45eQvqcErA4+s8/oa5KCenyZknbTwW1I8U57qOH8h3Mk8dXCc/BDpfzWJ3NojbzTpmrUdi/PCwP3xrNkxHvuRDW7Rb+7sDzYINkuDvEQ+ui5hvKWbiq7MZdMVDe0klNpLxbDvQfDQ5SzuqFD/BZOKdG7xNDsmfBTtd0uNkbTTmGnO9gYPd5N6H4HZnkptRl3Dp0NrggXj0mhN9m3sk01Byscex4VoO6V1o2xYrwYRTToCatREuUuRCONROuIdorpCWCvUC+T2Yem+XO7hJynyvEoQ6iEYDc1eCSaPytNopDLTIUS8UTsTQm/IK2atriigyWBPwVaBMhLQJV2VeHKWnbroG2FYRMC2YJUOQTjh2aglDpWLvoV0+oVWIvRp+r/UCuMHI5KelmeklhzLgShjGa47fIH8/UoR/yU8jg6A3iA0wBa2M3zTg0KEG4K4hkV2FVU7AVV38oEmZwynUYurG2F1Ns1YLwU6R4vEFF50Aa6r2OiIwLoS7Ghx6NiGbZAtBkJd72Hx1B0vLJmVt3VzdarHjagoG51qU5ymNyVCBES+UrvVkkVSbaZe0iRmdWUztMvEZcblTWxhPCMeQxbT1EOrSLY8hlYVMCfQ1bJujvYd68aTtS7AI7IEVB76panFeI2MFYmeHXGgwqQMb1PB8UecG5S4U0k5VZEepFmnSk+MXq1uIIBNWW9fzVVZ5plXPzm6Rj4TpZOCwCZCDwVFJOOGZKRMGXRW/Gn0e9NUrgTMHkxDq7SUOSb3eiCc8mU94Hj7p2z1zB0wVZZVCCB1wHLIdzkO58XveoRIpao6UhJI7kRAWm9Hh5soMyQyJAhx/dUcxedxxHZjZcgtnX8nqJgtawE0cApv1FMR5453aaRYr5LIQo0skaJ2dARYbtbYMy/Sp0OcO5MPkzRY4RFvobJb4vTImSqiMHW3B+guvjJ1co7m0t2oum3AWLdvCR5WWXq27DryuHlsTb8LEm/hWg8W95/Qy8Nqgu8HOd+J3O/ec/GhZk3ecR21NziHPgoe8C3/ow4S914/t+F4/wC6v28n7Ee0OPqGLdyr1vkxY47B6tLTqwcLAUc0R7um7SLDeZ45u9HC7OboNR7drZyh0iwMx34WF7becoAKFYTBuC5PC9dVG1c6Z3LvH2yAZYszW3wptCzatNha1FpFh9SixxotV9tI5HEjubZswaltiCR7YgisikZ6WjH7EWodUZI3TnHymYRKXmMbgxoSuNsWhConnbrUaK8kbUQjJXWLDyIRQ8yyQUCndockbSMwosYR7lHWsytmPllIUaz1BFIZV1nSCMTXoVYKnSkMr2tjVWU+YOimXM8Jg1vaR5miniMum1Ypr6g0BN+F4hIp2vNBhhp6F5oBRl3E5DuRC86CxBev+NrEM6KUnzDuoMgHy2wBZ4B0kgtocgXDLuV5QvLV7z8icIxaMaq82Ew78hMG0JFhD0A2SZxbmi44AqcHcACMluDUjjN1fAWMPvINwrhMGfU3W0wATaG04NEgBsz6HG8jCsRrWtKhLkixGNEucZ5/UKVZrILVDt1e6enSi+yUYGhftKZ0Fr3oy1hVdbcxb1mxqJAyZajW5cys2gIQamBepIOW3CTPaguth+AiDXrvNX43pO87zSoOJJcI8JSeza4IOC34pn8ncZrnnhMzgZRX0jYGziVU3m3uru5GTMdFGfSx5WxTdShNvrpb2sJRPzNsN2ZokuZDX5cZ+4oqN9kOkIWCeJ4+ZHe3F+MMM1lCEmWBIGF77tghu5GVI3XwlwAwp26Ku68g6+JfrWhRkkS8DZaefE8KN4wQoarkuBfxxOqbSDg9hF7c4jReNciibJw9kDGc8/BbmpXJYguk0RB/ZWsnemDGUbXotWF1aR8XbiMY7bDyPGi7WdiRw/7H3mBLwc+VA1+251amJxLvw2DmVIzhZr/sogjQzfz1dAOD3vJfSxbbahL0OS2DVZMBG9Vko67x9TBfeMCr5iIiRSxZ/seE+cq/ZXDpxZWz5tUWY+xfU4nUyZajV4mcNAea8GGvzxTHRiDxoBAsjwGjtFutgQTG+ETg9Bx36D3bmJOSTkQ1A4ss93cfOEXxQsqcmxUQPNrMhPiIbTipEFdRAaIoObpWgo3CZLRqXC7TLzAqHRI5w9ckdwVyO1hGwcHG65viMIsTKvWBGiNo05uig73LWwc1meUw20Ax9wppxY13gmqcxLpiKJJnotEe1QYf7lJjNrZqJHzbhbrJYghh6o6jBui25DVUuNvrnNFS1VSCGKsMUPGVzK9VHnckcySHYvOISeTxFCaU+Fh81DhYTH3ynI+pyTz3sc4c5zZ7qDZkDc82Pzq5zOYW1zCb4z7rYbZ1CkBW1BX7ClTvoQBcx9Ti0FtvO9AqhYR5B98PokM1evXW23xZt2waMar69Um58j6Aw9tmAUYtNsSfrZObVakHA/lWTxz0XREwforktmN8vwHCgn/csPa7ZRsW6cgmqVgisK2MXazn69lL7DQYftNKJT1U72puVwVJt3sY+a2t0MpMUpJFuOuY43HBOE21Wa1C7krc2Q+ZQrD1NZucr4WYiA8XiEnNMPp0tK2mKNhJq4LH+lk0Ve7kFOWqjb/c9r/pw+BjHjsahYdQodmgfNJzm5Ynj+xa9wNS0K7odXkGjZO5I2w2mO8o28aO5o17KwEOQKwYIvHe8CWfHm/gY7qxgIqpiOqOtAJEfpYyZ2qrAqt6NWLkqgNkNNryFL+N5Hng32PlM/OLnnHHAvoJFxLLTVVtNmKl9KJ2H0i7fwD9fGcsM2H2DwKBb2qsFdjwdMROTlhU+hV9OzDGxZB/wfTBP2XeomMU/t56+2tq8V7io1GwT5FwxeEB3FyML+2Jvd6iLrL7KlDVxuAt0xqpXuiCxnvca3Kkkf1jIfYO+W6HXDu1LtPq66KqobwlLFeWWoFOb+EqRuPW1h/fB1cpQq7DH0gAC5JJvGojpf/YXo5ZBr2XP2/13g9unhMLl4yY2v0rF1JfYgLHbTCfwG8ULufmJoq8vFN258hLvxc5HgNSyxM5m6uxiv0xDZiy39Zl2SNnAbfkOZr6tNGR34rY+I5Vlg9v3jGSWAW7dM9JvsGfCwD9npoztf2XW+jpwg/0rwMQfXxdmprKq8qvCzOQJz0wf+F4GuJuiDpyzRkzlZw3hN0ISzxpzg18Y64eHH/eHLw9fvX378NPT8/Obnz98+uXdl4f9bdhl1z3uac972Suw/vLdX/H87cOfz79/jRs+xL99EP7+6d1HPG173yUAe2A5wvPTu09vfvrw65enX798xlORXXSXCLy/ff+n775ZmD+/f3568/mfT08UQdIueZeyS92l7dJ3DbsKiL75/uuvv7ujeQbz5w+f8ER117hr2jXvWv4oNRQaUn9+fv/T06c3v/z2/OU9Ceuubde+x7BHWYSG+q/3T7+/+fjuH09vnt/9+8Nv/1+2Sffjf/8H",
  ];
  const EXTRA_SOURCE_B64 = [
    // slide-core
    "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",
    // slide-charts
    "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",
    // slide-shapes
    "fVpNbyS5kf0riT7XFvj94WtdtNj0HnXwYA7tGXmmAVlqaLptA8b+933vBclMlTUDAcqKzCAZDAYjXgT5709fP/3ph09/9u5as6tb8FfnUr+BjrHkSW+gneN3dy2lhzMdsvGL9v3aEp+jPeg82qv/QT/4dk2+tz1eQ3AubukaXfb1Fq49+JRBO1dy3yYdrzmE7LfJz2fs8Yb3vhWx5VjULJR+oqPzoUz2XcNTDAwfYnqUWBR/vofYaUxD4jubvqZp36UeqWGqhd/9mP5of6LZ/+NU03w/1Tj7mWqe4wz6YajtL58un/6c8QmCY8opS5a2YR3KNSc23HwC62MB0y1g3sYzeeOm1pF6r5niq1XcwsGLn2z9qI5u4dT34MaAao7/Dz5eodi812vvrTQKTEFv9ZpSbrCbcPUlscdSgkgsrwZI3Xmyp97SrVxdq1gn0KFRAM3c98JfmHvqfc8YAkbAUTkJ6cIHrHvMEnHMCUtWfbFXEnnz2d4YcVIPaXTVouxTPIksmhx+aZxbMg5+iUcD/jypKZ7GGQ0kgC0Wpaucae07n9BhpQaaUa2MBS/7eUKaIQy09FLZKdRRb+3qa6mN4kDvZTto9J7SNvkppouw9Hz1rcfNh31+4vx8P7rC3LU5TnRCX6sr6gZ9gb8WDglZXY1h69cQOeRB54ghJ/+OOfC5cU74cMOcxQeaDbdFe3ZctsXvOXDdZ39z6nO8iE1NOac8B/1OVVIfR8M+qNfcfA3Qij0xuNvSg083OaCGQWj3ky1YM5m+vk6u4GBA+I8NeZt94d3ByIZmmY6D3fjaedqBmUwbtOwlTLPJDSYxWTEWHY6ekrDad72fBq03RgQz5NnzZM8ydj4g7NgsEglqbaUWMdRr8aUlPCM2F5/ZZcelrA32xW3cSpD/8i1TQT6X5EnT/GvmHifxAHvFTmkpenthM/R6Y7/xb84XnfRtcRf1NTcxROAeFsu7Paw3RrAr+zUGWA30sl6HUNplKdzQD9jK+Fy4xY45cel6XlMGGVsMSyXY38nHYPrUQ8qEx6q9+Y17p8dyo49srmEivvrW+D64IEvDvxt66eDfZPUp+z4Y5Ql6kMqtI3oC17J2l5fL5Cypdv3U1AP10VvWXrNnG9NuYyWcT7BNiw2Dd7Ze/cVr7T4fQ93NyYwmyVnQ19GfcCIpwNHn4W8O2vzR5M9j02JwOZc0NiloOZcTrU0/+Hd6ezkBxxdVkVJOwnEAiwuDpgDb4vcScJ/9eRP4NsfjqqvdkGfRQ97FP+bjbYLbidb4i18C152eIXaNny1MY9OE3mzZRkBJemO/K+MPWimyaLcXBsikOElL5rIwIGGzxJhr16vFp18MO1Vhh0sKr0e7o8/schxOHbiHIdt+t4a2rloyWnvBWpt1Z21E0KEb0W56dOwIV/02mW0bNT25V/nVXmpTTnZzS7ZRV7eDO1sPczdBQldSw6YLtbWmVXCJ3gt7r2s1XUSXiY2S7ZHuzWljwbtjCA0cTJahj5PJaxvYzgaWtBcEO3JjCDyepGvYg+3aADcBA6F6LAfo3hp1GajRfoXBhjgozvdRG2rQ8FCJBoNVD0kiZ9vHPQLRKroF7+l+ey5aRvhhjyn3EjoNWVjnFud0FFbamAua37R/8VEWIh4iqU1uusdENK4gnBpwE6dQY+fwwNcmXgdQ5pQbXSH3gbd9IwuNgVoyKnJqWlzRUEsORRNPNdeNoMVn7Y3zqplfNCeT5nrHGQqS2Y5+FwsE1Wxh8TLAFT1udZpcU2g7mJu1b6cuF2+09nEa1cg14spi4spX1t5aNKHjINZeHM2SxRN1lgxovktaYNQFKG4lLXTKnWBg0LDE1EJaSYt8ll85Cz1aP+Usi7acxbhXyiLYkRtNL+QjYYnmHlbCko5cJR1pSjoyktHgRMOrSA3z1dTRbB1Xl/FdQkLM3yIizXD5BPkAklsYIeGgLWRM/jgg6njO97fF97v9aJzF70coUTKB3XGinS8HO0RGnNvH8xDX2P6gl/PsNGMmC9Iy9264KRbBgKEn7EOnDeTguOyFL4oa0dNS1GBXGoQ9z37QPkDToSWLaWhmtAzaxVa3yc5eYBr77E3vq9wVhvPWrnrrJ7RFT3EH/04pYln93ShmEhTSgE1yp57KkChts4UJvL+fv202rGJqXFSgnproFHMBtggwoo4EnqA+12J0tYy4Mp4Z/84nNpW9DzSCmBRv2a5wtUBzmdhv2hY7h0Xz2R0Wt3cOr+FUtyiKThInDTpvU9zBv+sJevR3E5/CBtrFbu3CkGZb3Cbsfjf5YSNO2UuxrAR+P4ao3NqylknXkdVM/mpZD9LdXBxNx5/jeEeQnyyMkgDybXUx6TnE5J8iELMw0Soz0UPoZCK26CIZJv9+xlbvsJi/w2L+DouFgcVGf0z0omGxOhI/zn2b8ix6yLv4x3wYOmM95kesVsIxP2K1csZiQbm79LdPvQ6mtQ6zkxOtQRb/EKLp9SF0Y7N8CM34rSzZ+OnN5G6GEhQUpNyppIPOoyRl/KbkffY3F22ONxdpyjPpOzuzzYh8h2UvBu6YszJv2icwZKajOmhsKgN2g9+nkjKrEM3KZqK5mdGQwbtnb7uCDc80GSf/PvqZ/RGfiG+Od9Amz8Fv8k6+LjHD4jto8c3nrrysAgP4R+I8OTLvkryHPZXwe7oZxsab6oBN76PgeYjdfglTAy/XYkVGcQ0Ig4HQiVBRUbZJP6JIKoqG9zjkoO1LJWsJiqlsToFYmio90ecls2W0jT5NhMuowskyoWKFkxPNJODgl43QLY3cbNEjdxv8adaKuu0fDMPKw4C2Lnu92SYYxBtXJ1Q8UPB7IHkHM+9h6D1MPSHYYoWRhXAP2DtR8ADFJ6Qs5HxC0vcg+x6E34P0Owhv1IGCB/zPMdprPq0Cmq7262Hobp86ZVGLPnPqHH3MvHPSMy81/mBFtrmmDMXyrWPNT7RsYvDvgieg24gJAknmpuICUXJTo3g3+Ovw8Xc2Jrs7Y/SBsd/h+YHx3+HuMyA/Y/QB29/h+YHx3+H+c0Jg448yi89FNT3PQj7LLLllxv8UaDWAyKwI0oO4jAUFMs3X1rMUCVAeN3nylEIYbUC1lPzsUQoEQqHFItVLVKBP3oJc9QJZRmPBQjPUKX64mJDKPvsj8q6p3OZoTHtHzkwxmE6YZPj5MMS9zQng65zZaDcnPrrdEU3KcGyBo8BN9JyXVIueUg92m9R+p8ZRWTaVJS1lk7Uk1QRzY6XqWpLMRDW+xH58oP8sLsq8YU7MYVJQZkEBqt8WTa0FZqqDHxGjJlW/rWbYOY9+G4OxLKDE0sRgVrOWlMR5VX2xGnO2oqvrs/U8pxh9E76kZFuFY6sQQYw4ZVv0kH3x29z22d+Y+20OZ5qZkiSrnGhlmRwOsVcGGoNV0LuTj3QxjAp6MRtzBpyQSCtc1W7lzFpSpeNxtVlFnok26aKy3rV3q5tXObnqkhAjEkNzJakLvoU8qZEDhknLIIPKK/rpebpCiCehWs7bauB5VDGO+CZlg9W66CkMIF3PLtymqPD/rkctAqai/DmeZorQA7LepiYi40DVMNIUa/tW7ZMiE2ujre+sz8QqFYSa6aqwi5plC0r0EVVT11yKARXnR5UOU6PZOpesfXdWX8Ov7OL4RVWYzEk1C3A36csxd7HeBuxJHN0lVs1paEyYJU0fuQqbD2EDE8+231nFPKfwyr35RHhpSpRUoWDuI4088HRM6flYl1EbNvbVgxn4yO3nkisTMmvID0F8s399PNpYN+OkkT6bVbrENJFOBPkjlzBXxwp2B0oCSuS+7SqUPDAFyDw6AdopLHcjB00x0y6KB16mO0U2TS/jOqI4MTvCpAWGHjzdJwCQlJOGu3bMhXnyAgG84+55YLEisPwBEFUTbRM5ay5NwSTyIBLAr8g+ISVz5vdz0fSm1FkOEDunhXEoEhGp+bs0OSUgF8/zEgBzBFzMvlQFK0RQ4nuoUdV3oA863hpcyTOoScxxlGPimxuZHAoPXmdy0ZtXaa5IHYD1ldEpcT8URmllYIWoUuXQmuy8NNpZjqleBz5jZsPNx+7pcdESXTP/AfBgbYI4IKnq0Ain+AJjmVuBcUm3uTHAefTAEi4WTudRWDmpySknxgpS4wbalSi1KsgXsOETK/LoV9lm6DWopOyCpmpTTsSCQq924BJZZcyTfsC42MqN5229uLr44IYRStSOJQb6Bh2xoP9I749NCFcBMZKDuhkx4SRZQIQwgZvKAXfp6Kt5bbIWXFV+7pzf79Rm7hxOqWXVInrKqhdmFUdahSZYH8aisMgDdQRlLyWq4tFaY+oBgJtUPU1wYvIaPCkifuiJGx55QGEGAGQsV+iwikrwim8wYPiOZIgaWwfqSNlyaARYWYSvUSBD2hlam/TD0Cpzau97XnzEbN0XO1Nsopv2Iw+smoIgPDCl6lC/DnG9V8oWIaRWEZGPGQJSptTsdC0LmmE4v9/pbB5EWvGS8ScZMUB3ZOwZvhJL+qisAl6F4Uu8lmYEO+JQpGqT0kGoVevFupqoLzqQIKTO/4/ocr5fXLOV+rAft7sx5ujvZHm0jplWnqWf0zrP8RZHEFWni18dJXs+6P9jGhnViWe0UUd6mja7Gs+jmOYNknQdPmEj9zgJHjz1WTXeJvfpqZfBGj/oXsNdD0erNJkfB98x2vG0Qa1m3qe8esUbO1X3KPg3f55EtGKzVyzX1+CtM6Bn45jfuZf9dqJOYgW/ms/exhSj5rdKl4QuA1zQLpAJpYU9AjduOaAJsLXT+fWCLghc4YRsegztDHwCo/0ARipSteQHcCoP0a6PzGCvl4ZCLNEZeKQYHgFea8fhhaBcGQeGRjxY/2Gf4w50eJtyLewooU/IUpM6IU9NeiHToZOFXIfOBoYh1iythIlxuDgEWgaBDGv3QUeVgVlYLn5AqHhTRTWHAbHyQKeOGG6h0zLQKdTot9VACG52aAAvCe2OdAj4T6vfjEwsYy9pDT7udxYwEFm1O1T57g5Vsks96e4O1TiLXHeoqk5py4Rk7f0dquDGNSOAGd0ymr3PY795m4sdPNa5dzRyvq5LSfNaSTkuJZ3GHTn1u0tJbV1Kav95Zeq4YVLPV6aWDPMs992VqbyuTOVxZWo6+aC7K4EnEXarLNXq8+l2zfi6uFT/sQMVBGWpsV3xoxmW9TBERE8f7MIUoirzUQRfASGst1Vbgzph1r5pD+RxLY2+GiZVZFO8cMY0usNcrDfeiTHajrwin+IfHh/RDMgeQiirB1oNBH+tRFWgdZSnYmBwdg/odkx5TV0TPIKgiiguWygYy3fQ84KQjvi5zVsNhLQI0S0qWa/Rrjogv8h74taz8jgwLnP1gnRVkwOWSci9cxewIjLrATTmbOkzkDYvBvnghK/xo9klnzgqGSMg2oWBbpe+DvM43szbSHMa86NNZzsfzQJvM1NywSqqQQemrrdqGazXmRtplZuCjr3FTUQJCE7gBLynPLcRADZiY+cJknsSIAVw42ILgeloyZeqCk5udgQF3KUSWK3BoBCMgB66VMvCgaA6r4jBWdhRafCq9MPk1I9djsL+IJAFHel46ayIpNSMBf3QkAaMz8iiAjxvXK1hOTHlvnrPPFaoaY6+gz+kQzj4ZSe8ZsIzA0I+44/JXV12Lq/JQ2ewkqUcXgIM3VCnlHe3EhPnagaJp4E58bgvOadyvZw1i7fRjqxgKESorIToQmDrjjVvGiIBcMyhE/lCn80uC8Pkdp6cVDtsQ+wp2AOUTcvcWcCovJdkxeQEK9rkjLxhUySTu0rldvkJO6JT47E6+ZPUm0JdLVFeLHRvETvakc6kC5H24FeGk+KpP12UqXM82jwSnrLkYcaRXVvy0siVe9p8aJBMded0mfjY/UipgxC8sYI81aXLKPFQJ88jclnq3u+Ww6ITC4dZN+RKZGUJSYUPMjoPmmfmgSfQCCfsLUa7tciVDDrdTNXbHRPmsykfDT03rJ8dMzR2wxiQLeqo2bIibEi7heWpKdE25aSTE3L7/U7Mgf9MHtWAaRqlx5kuRzBXyyB1TlFcqHbUBlrrnGqUI0wl6ByGx0A8Qwh2NhzR4kxjPdLk17p0qymwP5XE6mk8fmdGZpm56cri5JB5+i4LdX7k8mlcDiwWA8fdkWLIt8p89HOAttGEpX+CCKdbol13N7HG2/Fbn+yWjd0P7eOC57zmyJJCyjxojbSooosoHhNjRX5cX++u63KHaE6wJUUU8UsBVRbpg+GiXp1ScviKeKZbt9yI/PSQyPZsyj17eUihQnr7LGPqOp3nJbtkmBMeQHPHAt6EQZ2+mzz2Uzdt9VM5yrr1RXbdVVIlQTUeLJedXztk1gqITZWLJiNNPP6xI9Zo95T8KGyKjGTzBztPdAx7+mA19kkj5fUHPzN0eYcUuzLtbMsH/xSZmumyXLaIHYpdvrVVtLKScc3n/GiX4H68fPr26U8//PDpt18/f336r89vb6///HT5weH9f//v/+DXjz9e5sefPj8/v37/hpf+Ej5k+PXpH2+vL3gZP/z85e2n5ye8S5f84Xf0/jNelUv98PP3t388/bxEbH/A89Pry8vTT99e3/C1X7y7eP8R989fPv/y+vL5efXpwx+yPX95ofg+/g7X319fKL9PF//hBH9+/f7X50PJvnzE9PT819d/HjwnVVyAVu75zjP17eL7R13++vQvzgAvg7uED1Xx/PS3b2vQ8KEaxuzDh7P/+vkN1vH0/PrL2+e/kytdwoc6+Pr08m0KUy7hd6f39fn7b+T5cJnfMGV+7Jf4oaW+ffnl12M68cMZv71+12rFcInxdxlORh/TJX44pd++fab6Y7nEDw3329uXzy+/yPJju8QPl+j7t+9vL0vidJ7Vj//3/w==",
    // shell
    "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",
    // base
    "XZZNby01DIb/SjTrIYo/kjgsGSEdRGHHWdyqiwJFutLVFQJ2iP/Oa2dmzrSVeiae2o79+OP03+XP5dvn5SfqudckG41cVUeSxJQ0a62l+7FlrvdQ2iAdWsfTX4UDpptrbhdLSQ+foXQPDTm9H0+JS5LcQuvTsiIqWCbL9ab5uB2nRJY7tZpqZpMa/qetn6b5dujEH+fHuzcRCVzHPRE7wfVmWbVICyEhwZpLHW2e4BXP5hqaTsWepnXfeuiqv2p+xa4Z57DeT+HxVPaLzvtn1jxjIc5tlF2FJBLcrU/JM53n/bbTqCf30zeiLGVEoFTinkNzStPHcZ7eD5O4mB+RzTjLlVOZnOjkRDsn/sBJ9izlwUkmG75wopMTfeBUTk7lwqlcOZUHJ3rHiS6c+AMniQzlwUkOMvyOE1040QdOZed0Rja7MYJreegZXL9kdgjutl84nBaSdj8IruZa9+Aumqf9xeuhWWYL8hVY8EMx55Du4+NF9t+LGNPebz4pc1pjZo5x2+dIjzFKZ+NinhKXbX9m7qHNvbnk53jeiFEz7IZcDHPvKYzYFblaEZe1dUrMNzK/mZAqQ7+4Sgg4lfvIxrbhPDIP87HuNtBv/glBKZqP9AmFr4aA8NmiC2jAR2YuEiybIRv2E3Vcc2tYMgaEnFzNT5r0jrDIOvlq60ZR/DIUOnlAnCMg2kBpFoOI77q5JLmz0+usOIOufwLC3RzDzI/mRVQwbPi8OcI7l4lVokKN6Qm8pVusRFLPxX3abHvflEE8jvcwmPYla/EaEFKFGWrZVBwwQDefy1Hwh8SYR3xsgv4bzVxmz7m5phgqA5zN+ZM3diY1rVGTIeDvtbVa2zxhX2PPDF9APiTG3oy9EUBlXMrR3MMqgIOVA0Ju1JhxfTFzvY4J7fH9gAd598C3+XYgpeim7qYa3yvYEb4sdODHZdD0LVV4TNeGqjspkWrRtsUxjkO9okMARmqxkBXeBnAV8SWahUQhI43+CBRcRcDpSAQyVsolUUo7gzvHKggwg/vcMFajJMJzWq8lirLVuRMKoSQVzFSnXNB0NZtQbDNnws6E2U+OhJtaaGqhBxKUklQdiTbfxxiAgmkDksoS3S+C74iTCbuheZIMO5cHFkskJQjSv/Jp/54i3zowHunUbrhG6eENAZbC23lbQ0Lmt+/RANkY/RFty4Ze2s5sgLji/ZFn97Q7WoXFop4pYrDYJ3tUHqd2GCNTQSzIoHqj6szdfJKxZ+bgl+aD3GlnLLYP8uT/aXlZl3/wj9Lz8tvrl7evv7/+tazPZaWVV1l1rWtbO1R++PlHvH95WZ+XPz5/efvm19e/3/DC1rEStOlUeV6+e/rlexxg/+I///0P",
    // board
    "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",
    // pdf
    "ZVbLqiQ3DP2VotaVwpYfsrOtCVRITxZZ9GIuswhMBgIZuJDZhfx7zpHsqntJL9qWLcl6nKPuf9bX9ceX9WPatSyxHGWPKWjEdqm74KjuMfY0BN3L4bu2txZ0meoSFvMg4ZS9PCVC6cBuwa7WLIvsEQsUZYmmKEfcUyra7ejSs52UZyzQOhgHtdoylRFX9FBPPvhp3daPfAcB+cmR9xREmp0s2XTbHoqkITAH39W9Z9XlMqgwSOOmWB70YU90SxoBhV1raxaGUE8SV6FbhT71Dogy9caKHM2FyEnFQ+/c9cpd3+WuV+56564jdzqzwJgkHvOToyOjkKqd8G182VG+BLq3CPxAUZlel2lnJeij7+VsbGUYJcCJQwRG0VrlxbxbNAQ1FYeO6U396oezwDFbhU9WESZ1AICO2LLhk1vzyOinH9fs7k8sseHPkcftDansdsRZmthL7t/Obs30Hn3pzm3oM+dBldNS8dIA3dLQTbR+VylowB7wqVSWrngHQFExPxo7Gr3X0mN7IPCUQ1vaLi2IHpC1ikLWICwFOoMPe6I5Z/Ks701j6MQaKBbYa6PipKSIdwJQY/TS44E1J81MTlUys7LylGhQdkG816cRZFLGgTRAZicm8O1nDCg5M269EGCkAVoUclFu2zPBGxqNmUKeCbhVlmIcc7kYQeEon/mZSUtcYdpI51yxVRaCBpl4hb3a9NMOX1CXGrPVVVJfLLjMhXnk1MvD9OC9hlKezQfGYv0VHJO/jGysPiPS6USeLE4s6tQVtyZGqGJ4dI5Pzjcn2kJsB9INUDDC+chobDgkScEYVzUp5ZRiHMzwMTKpWwfH2So7mQJa5okEqyypnC/G50l47s7so9FVsjXhNvE9curgQQNgZO8xV5saIZAxOzyiHZAzyy3cAZf+vtXUeK34dfBZpUu95la1sXVUtMV/BKYSu2V2o19ik8OoaI1sl0Vs7iO+mYY6p6ZZLnq+5SMpanR02vqMfiuZN5sIPlTkInpZhn36X1R+226rNj2128PUlRFYNPiO0ArLVtnvA5DtgXMNzOFpgAEI2omCKWdipx6XjGkXQ1wuU9A0YExdXl0+QIvQY73urY8hXfaXPP1Pebx/2YfbdRg/hFDU6fmw/jR7uGLSoDlRiiYC731gLgOBTXO5rtPeUmWhzFwhkyrNvUt5mOx/CfDKcYstdkK4hoxZy/8WLQLVAUXpvO5R6wNjX3utpl5TeVSbyfbbjNkrD6WXqvOeRWta1Pz1wCHS8Yr5az0Tvb1LEsqppAfFLmkG93hfmU/r5239jr9WL+vXP//644fXL1/X7SVscZMtbXkrW4XCz7/+gtOX9befPry9/YzP9rL+/f33b684161tfYu4jpcNNP79Dw==",
    // conv
    "RVTLrhQ5DP2VqNY9UfxMzJLSSI24sJtacDWrEUhICBBCsxnx7xy7btf0ostOjl/Hjv/bvm+vnrd3tLo1HvvLt/O0Bpmnp5Zyfe/EnX2unajHGrikPowaVCdfqZrZTJ1iaGO+E8DRqRT4SEgpkMYRffHaIUfnWA3AuaKt+oeipFDw/0TSbSEz/PsOhSngozMPQXLcfTluU6KJMHffta9Afi1hKWnTA2lpLMadTqVKUwaS0R7TZ1TaBnvLilHZdD10T036ZMP5ZIVszfMfbByojttZH52BaDSkTeOeXB48Pmw38JtG2p3piWaXuVAX7DVrSZ9Je2HWSX2JRxmc9g1mtlN1QWaGV2eVxtI8WyZ75AW4xwnxhYN4WuKrZdMeQBylKfH+cJagC3aGrOiRMEWEOT1r07NI0C/xItpBnmGgeMHahZ6t7Oc985hptDxP5wUtCXf5KZ8XyiHC1u8gaAye++pDxZGndQnGrdAUGFrWMgCBiI65u9UpWstLEq5jSsvOC6fHPiSHRIhEKq7FBKsRa2rqMjCQaM60UXBSjD3aYiSe7mJZ5BAM4pW6T/gRBJZKTjXSPaaai3nLLiNnYY4k8MpWQYnOyFblGIjb2QIU2yI9DRt+pIc9Ls7jwY+e3Gq1SfPNhIYe2f09H9nJr7y0gqmGlwmFnA7y5H9YTc2Rc7tLPf+M9YDSKmNadzwIUPzS3dX8gpZke33K44WK803FHZUFigU1Ya6UGftYuPXFnsvmYgbbCGMAPnMhodFhNGsruNmqtUAYj9wthB2DuCuS+tVjjLzH/sEzg46G1hPF0y78sHotgkWWKXUWdBi6idS9qSd8Gld60zzSvUicy5BccyoxR5z8XflSbgoeXKzi6YpG4SPn7tGaD9vft+0ndu7z9unzl49//PPt678ff/zcbs/jRje+yU0BePP+LU6et9dPf/0J4TzO36/f",
    // hwp
    "XVU9b1w5DPwrwtZ7gvglkinv4YAt9spzEcNlggRI4SLAFUH++w2lt7ZxbvaNJFKc4Yj+dXm9fHq+/M3Ux4xo2Qf+6GDpLJkbqza2+uBGo/scdmJtxD2F/HjD0tOVG2u3mNRIC8+GfKHZyLoT5Z1mHzGllhXbB9anEBVOznVuTPNKw3NkpVHdWEXnPXoa2yojnf2IPpM8GyOv2mzRlWj63icHZh4khT2G4PzgsChsAdqOfOrrvAzg2nffNNXznt2mhTTCBw4e2V1SoxEKQT0ly/CiH11mamHUh30kJqU71jnCap2M9ECeUfuJOkGoMeJ58kP+9r92fL5c31tUuQ8EKO97qqgYRqs3hiTAUlpT56U1VStk1bq0pi4k6xirR50jss0tvOAgtAIwrZiHsEopD0HvaMRAyY3R90g5qjEkUhj8Vr/d2AvPcF6NLKLAWkLg15cQ2mcJUT5T+AWY0IIygJ0+Mp8f8MNnC3NbpCJ3XtpC1LmPIi3VkIgNGyhV+pywsiwna125LCtdxPIjdnvySjfoVoZF+AHDUgWvdUb9c9/nkGcFnzjqNryfd4w7h7dHPHqQCaOdeR8Nvp2XP6FIpNc7+G7eWkbSpyrqeCyuioNLlBA0fDHCo3zjupjnvgG1L9N50wdxeAfRChtMX97VBAV0jtzjCb9MM44lKVoKrCm+JaaK8wCXE1dcjDTf5ykKz/d9A8YT0X1thrblCMljYS7MwznXPvwLrHP5F1gM0B3xdVwQ1maXPNMTqnfMqUn1UjwYLo9OypZ44RmmNcDSEwbzLkx4WdBscJaGe4KUsWqCwFcmURKO0JKU8MDXdhgGkJwDAViN+UAUTd7pTCodaZb/CYMsCdigsS2fsusx8VzznJ88qmyfBlFrDgywwsAaNmsQmUJtlO8yUsDWs84Fnhdx4ZGbJsbPLHUM3ajzoINXC2w0awAiDDxs2WfBqaWt3WQ7ukw0l/zofto2UUGICz1PWM/5ePvetntELj+Bi5xGu23Hfb68XC8/8V/l+fL1+48vf3z79/VyfR5XuvJVsPXn/Z+/sPByHZDW6eXl938=",
  ];
  const RIBBON_COLOR_B64 = [
    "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",
    "5rsE/EF+hlImepdshYA//Oevv/4/",
  ].join("");
  const EXTENDED_COLOR_B64 = [
    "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",
  ].join("");
  const decodeSourcePayload = (b64) => JSON.parse(new TextDecoder().decode(inflateRaw(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))));
  const SOURCE_COLORS = { INK, MUTED, PAL, BLUE, BLUE_L, NAVY, GREEN, GREEN_L, RED, ORANGE, YELLOW, SKY, WHITE: "#ffffff" };
  const SOURCE_ICONS = {};
  let SOURCE_GLYPHS = null;
  let ICONS = null;
  let iconDataReady = false;
  const registerSourceData = (data) => {
    for (const [name, ids, base, accents, scale] of data.t) {
      if (base === null) continue;
      const transform = scale ? `scale(${scale})` : undefined;
      const layers = [{ d: ids.map((i) => data.p[i]).join(" "), fill: SOURCE_COLORS[base], ...(transform ? { transform } : {}) }];
      for (const [color, accentIds] of accents) layers.push({ d: accentIds.map((i) => data.p[ids[i]]).join(" "), fill: SOURCE_COLORS[color], ...(transform ? { transform } : {}) });
      SOURCE_ICONS[name] = { layers };
    }
  };
  const EXTRA_SOURCE_DEFS = {
    // Source Omega geometry rendered filled while SOURCE_GLYPHS keeps the 3-segment array contract.
    symbols: { layers: [{ d: "M12 2C17.5228 2 22 6.47715 22 12C22 14.5534 20.7622 16.7268 19.4785 18.3008C18.7209 19.2297 17.9248 19.9758 17.3047 20.5H21.25C21.6642 20.5 22 20.8358 22 21.25C22 21.6642 21.6642 22 21.25 22H16.0791C15.5222 22 15.0646 21.5766 15.0098 21.0342L15.0039 20.9248L15.0117 20.792C15.0494 20.4866 15.216 20.215 15.4619 20.04L15.9131 19.7012C16.4979 19.2418 17.4369 18.4305 18.3154 17.3535C19.4926 15.9103 20.5 14.0652 20.5 12C20.5 7.30558 16.6944 3.5 12 3.5C7.30558 3.5 3.5 7.30558 3.5 12C3.5 14.0652 4.5074 15.9103 5.68457 17.3535C6.85574 18.7893 8.13434 19.7527 8.53809 20.04C8.81907 20.24 8.99609 20.5662 8.99609 20.9248C8.99605 21.5186 8.51473 22 7.9209 22H2.75C2.33579 22 2 21.6642 2 21.25C2 20.8358 2.33579 20.5 2.75 20.5H6.69531C6.07518 19.9758 5.27914 19.2297 4.52148 18.3008C3.2378 16.7268 2 14.5534 2 12C2 6.47715 6.47715 2 12 2Z", fill: INK }] },
    // Blocked linked-picture placeholder icon (PD-542, 24x24 MIT source path 1:1, see THIRD_PARTY_NOTICES.md).
    "image-prohibited": {
      layers: [
        fill("M4.5 12.6865C3.96653 12.5142 3.46321 12.2747 3 11.9782V17.75C3 19.5449 4.45507 21 6.25 21H17.75C19.5449 21 21 19.5449 21 17.75V6.25C21 4.45507 19.5449 3 17.75 3H11.9782C12.2747 3.46321 12.5142 3.96653 12.6865 4.5H17.75C18.7165 4.5 19.5 5.2835 19.5 6.25V17.75C19.5 17.9588 19.4634 18.159 19.3964 18.3447L13.5742 12.6431L13.4458 12.5266C12.5675 11.7885 11.2589 11.8273 10.4258 12.643L4.60326 18.3437C4.53643 18.1583 4.5 17.9584 4.5 17.75V12.6865ZM12.5247 13.7148L18.3305 19.4014C18.1489 19.4653 17.9535 19.5 17.75 19.5H6.25C6.04613 19.5 5.8504 19.4651 5.66845 19.4011L11.4752 13.7148L11.5588 13.644C11.8501 13.4316 12.2596 13.4553 12.5247 13.7148ZM17.5042 8.75212C17.5042 7.50831 16.4959 6.5 15.2521 6.5C14.0083 6.5 13 7.50831 13 8.75212C13 9.99592 14.0083 11.0042 15.2521 11.0042C16.4959 11.0042 17.5042 9.99592 17.5042 8.75212ZM14.5 8.75212C14.5 8.33673 14.8367 8 15.2521 8C15.6675 8 16.0042 8.33673 16.0042 8.75212C16.0042 9.1675 15.6675 9.50423 15.2521 9.50423C14.8367 9.50423 14.5 9.1675 14.5 8.75212Z", INK),
        fill("M6.5 12C9.53757 12 12 9.53757 12 6.5C12 3.46243 9.53757 1 6.5 1C3.46243 1 1 3.46243 1 6.5C1 9.53757 3.46243 12 6.5 12ZM6.5 10.5C5.6665 10.5 4.89255 10.2451 4.25185 9.80892L9.80892 4.25185C10.2451 4.89255 10.5 5.6665 10.5 6.5C10.5 8.70914 8.70914 10.5 6.5 10.5ZM3.19117 8.74828C2.75497 8.10756 2.5 7.33356 2.5 6.5C2.5 4.29086 4.29086 2.5 6.5 2.5C7.33356 2.5 8.10756 2.75497 8.74828 3.19117L3.19117 8.74828Z", RED),
      ],
    },
    // No source counterpart: kept as the reference ribbon drawings.
    "currency-won": { layers: [shape(circle(12, 12, 8.5), PAL, BLUE, 1.6), ink2("M7.2 8.2L9.8 15.8L12 10.6L14.2 15.8L16.8 8.2", BLUE, 1.6), ink2("M8.3 11.4H15.7 M8.3 13.8H15.7", BLUE_L, 1.2)] },
    "even-odd": { layers: [shape("M4 5H10V11H4Z", BLUE_L, BLUE, 1.4), shape("M14 5H20V11H14Z", PAL, INK, 1.4), shape("M4 13H10V19H4Z", PAL, INK, 1.4), shape("M14 13H20V19H14Z", BLUE_L, BLUE, 1.4)] },
    // PD-1086/PD-1089/PD-1090: filled RefEdit collapse/expand range-picker glyphs (adopted PD-1086 path: cosine 0.959, IoU 0.852, ar_diff 0.008) + PD-1090 10 header/footer toolbar icons.
    "sheet-refedit": {
      layers: [
        fill("M12 2.25L5.25 9V11.25H8.25L9.75 9.75V17.25H14.25V9.75L15.75 11.25H18.75V9L12 2.25Z", INK),
        fill("M5.25 18.75H18.75V21.75H5.25Z", INK),
      ],
    },
    "sheet-refedit-expand": {
      layers: [
        fill("M5.25 2.25H18.75V5.25H5.25Z", INK),
        fill("M9.75 6.75H14.25V14.25L15.75 12.75H18.75V15L12 21.75L5.25 15V12.75H8.25L9.75 14.25V6.75Z", INK),
      ],
    },
    "sheet-hf-format-text": {
      layers: [
        fill("M10.45 4.2H13.55L18.8 19.8H15.7L14.55 16.1H9.45L8.3 19.8H5.2L10.45 4.2ZM10.2 13.6H13.8L12 7.5L10.2 13.6Z", INK),
      ],
    },
    "sheet-hf-page-number": {
      layers: [
        shape("M4.5 1.8H13.6L19.5 7.7V22.2H4.5Z", PAL, INK, 1.15),
        ink2("M13.6 1.8V7.7H19.5", INK, 1.15),
        ink2("M10.4 11.6L9.7 19.2M14.1 11.6L13.4 19.2M8.3 14H15.8M7.9 16.8H15.4", "#1877c8", 1.25),
      ],
    },
    "sheet-hf-total-pages": {
      layers: [
        ink2("M4 19.8V1.8H14", INK, 1.15),
        shape("M6.3 4.2H14.5L19.8 9.5V22.2H6.3Z", PAL, INK, 1.15),
        ink2("M14.5 4.2V9.5H19.8", INK, 1.15),
        ink2("M11.6 12.8L11 19.4M14.9 12.8L14.3 19.4M9.7 14.9H16.4M9.3 17.4H16", "#1877c8", 1.2),
      ],
    },
    "sheet-hf-date": {
      layers: [
        shape("M1.8 3.6H22.2V22.2H1.8Z", PAL, INK, 1.1),
        ink2("M1.8 7.6H22.2M5.7 1.8V5.5M18.3 1.8V5.5", INK, 1.1),
        { d: "M8.8 10.2H15.6L11.2 20.1", fill: "none", stroke: INK, width: 1.15, cap: "butt", join: "miter" },
      ],
    },
    "sheet-hf-time": {
      layers: [
        shape(circle(12, 12, 10.2), PAL, INK, 1.1),
        { d: "M11.8 5.2V13.1H18.4", fill: "none", stroke: INK, width: 1.2, cap: "butt", join: "miter" },
      ],
    },
    "sheet-hf-file-path": {
      layers: [
        shape("M1.8 21.8V7.6H6.2V21.8Z", PAL, INK, 1.15),
        shape("M6 12.6V2.2H14.6L19.4 7V12.6Z", PAL, INK, 1.15),
        ink2("M14.6 2.2V7H19.4", INK, 1.15),
        shape("M1.8 21.8L5.8 12.5H22.2L18.2 21.8Z", PAL, INK, 1.15),
      ],
    },
    "sheet-hf-file-name": {
      layers: [
        shape("M4.2 3.2H19.8A1.8 1.8 0 0 1 21.6 5V17.6A1.8 1.8 0 0 1 19.8 19.4H4.2A1.8 1.8 0 0 1 2.4 17.6V5A1.8 1.8 0 0 1 4.2 3.2Z", PAL, MUTED, 1.25),
        fill("M8.6 6.2H12.8V10.6H8.6Z", "#52be50"),
        fill("M12.8 6.2H17V10.6H12.8Z", "#a8df65"),
        fill("M8.6 10.6H12.8V14.4H8.6Z", "#38963c"),
        fill("M12.8 10.6H17V16.8H11.4V14.4H12.8Z", "#1e6b29"),
        fill("M2.4 12.2H10.6A1.2 1.2 0 0 1 11.8 13.4V20.6A1.2 1.2 0 0 1 10.6 21.8H2.4A1.2 1.2 0 0 1 1.2 20.6V13.4A1.2 1.2 0 0 1 2.4 12.2Z", "#145934"),
        ink2("M4.3 14.7L8.7 19.3M8.7 14.7L4.3 19.3", "#ffffff", 1.7),
      ],
    },
    "sheet-hf-sheet-name": {
      layers: [
        shape("M1.8 3H22.2V17.6H1.8Z", PAL, INK, 1.15),
        ink2("M1.8 7.85H22.2M1.8 12.75H22.2M8.6 3V17.6M15.4 3V17.6", MUTED, 1.1),
        shape("M1.8 17.6H10.2L7.8 21H1.8Z", PAL, INK, 1.15),
      ],
    },
    "sheet-hf-insert-picture": {
      layers: [
        shape("M1.8 2.8H20.4V16.8H1.8Z", PAL, INK, 1.15),
        ink2("M2.2 12.6L6.8 8L11.4 12.6", INK, 1.1),
        fill(circle(16.6, 6.4, 1.2), INK),
        shape("M9.4 10.4H22.2V19.4H9.4Z", PAL, "#1877c8", 1.2),
        ink2("M15.8 19.4V21.6M13.2 21.6H18.4", "#1877c8", 1.2),
      ],
    },
    "sheet-hf-picture-format": {
      layers: [
        shape("M1.8 2.8H20.8V18H1.8Z", PAL, INK, 1.15),
        ink2("M2.2 12.8L7.4 7.6L12.6 12.8", INK, 1.1),
        fill(circle(16.6, 6.4, 1.2), INK),
        shape("M21.6 6.8C22.2 7.4 22.2 8.2 21.5 8.9L14.8 15.6L13 13.8L19.7 7.1C20.3 6.5 21 6.3 21.6 6.8Z", PAL, INK, 1.15),
        shape("M13 13.8L14.8 15.6C14.5 18.2 12.6 20 10 20.6L7.4 21C8.5 19.4 9 17.8 9.3 16.4C9.8 14.6 11.3 13.8 13 13.8Z", MUTED, INK, 1.15),
      ],
    },
  };

  // The base64 + DEFLATE source payloads are large; decode them on first icon use (or first
  // `ICONS` read) instead of paying the cost on every page load.
  function ensureIconData() {
    if (iconDataReady) return;
    const sourceData = decodeSourcePayload(SOURCE_B64);
    const sourceGlyphs = Object.fromEntries(sourceData.t.filter((row) => row[2] === null).map(([name, ids]) => [name, ids.map((i) => sourceData.p[i])]));
    for (const name of ["chevron-down", "chevron-up", "chevron-right"]) sourceGlyphs[name] = STROKE_ICONS[name];
    SOURCE_GLYPHS = Object.freeze(sourceGlyphs);
    registerSourceData(sourceData);
    for (const b64 of SHEET_SOURCE_B64) registerSourceData(decodeSourcePayload(b64));
    for (const b64 of EXTRA_SOURCE_B64) registerSourceData(decodeSourcePayload(b64));
    Object.assign(COLOR_ICONS, SOURCE_ICONS, EXTRA_SOURCE_DEFS, MANUAL_COLOR_ICONS, RIBBON_OVERRIDES);
    // The reference app draws bold, italic and underline as neutral glyphs; keep the theme text token.
    for (const key of ["bold", "italic", "underline"]) {
      const spec = COLOR_ICONS[key];
      if (!spec?.layers) continue;
      COLOR_ICONS[key] = { layers: spec.layers.map((layer) => ({
        ...layer,
        ...(layer.fill === BLUE || layer.fill === BLUE_L ? { fill: INK } : {}),
        ...(layer.stroke === BLUE || layer.stroke === BLUE_L ? { stroke: INK } : {}),
      })) };
    }
    // Two-tone ribbon drawings win for every toolbar command that has a matching source drawing; the
    // first payload carries the shared commands and the extended payload completes the rest.
    for (const payload of [RIBBON_COLOR_B64, EXTENDED_COLOR_B64]) {
      const ribbonColor = decodeSourcePayload(payload);
      for (const [drawing, keys] of Object.entries(ribbonColor.k)) {
        const spec = { layers: ribbonColor.d[drawing] };
        for (const key of keys) COLOR_ICONS[key] = spec;
      }
    }
    // The paper orientation and pen lasso commands keep their 24x24 source paths 1:1 across every ribbon and palette entry.
    COLOR_ICONS["layout-orientation"] = PAPER_ORIENTATION_ICON;
    COLOR_ICONS["pen-lasso"] = PEN_LASSO_ICON;
    // The three linear chevrons keep the one common stroke path (PD-779) over any source drawing of the same name.
    for (const name of ["chevron-down", "chevron-up", "chevron-right"]) delete COLOR_ICONS[name];
    // The status bar -/+ buttons keep the linear 8px glyph over the source magnifier drawings.
    for (const name of ["zoom-step-in", "zoom-step-out"]) delete COLOR_ICONS[name];
    Object.freeze(COLOR_ICONS);
    ICONS = Object.freeze({ ...STROKE_ICONS, ...COLOR_ICONS, ...SOURCE_GLYPHS });
    iconDataReady = true;
  }

  const ICON_TEMPLATES = new WeakMap();
  let iconDefUid = 0;

  function buildIcon(document, name) {
    const colorSpec = COLOR_ICONS[name];
    if (colorSpec) {
      const make = typeof document.createElementNS === "function"
        ? (tag) => document.createElementNS(SVG_NS, tag)
        : (tag) => document.createElement(tag);
      const svg = make("svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "16");
      svg.setAttribute("height", "16");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "none");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.setAttribute("class", "eo-icon");
      const idMap = new Map();
      if (Array.isArray(colorSpec.defs) && colorSpec.defs.length > 0) {
        const defs = make("defs");
        for (const def of colorSpec.defs) {
          iconDefUid += 1;
          const uid = `eo-icon-${def.id}-${iconDefUid}`;
          idMap.set(def.id, uid);
          if (def.kind === "linear") {
            const grad = make("linearGradient");
            grad.setAttribute("id", uid);
            grad.setAttribute("x1", def.x1 ?? "0%");
            grad.setAttribute("y1", def.y1 ?? "0%");
            grad.setAttribute("x2", def.x2 ?? "0%");
            grad.setAttribute("y2", def.y2 ?? "100%");
            for (const stopSpec of def.stops || []) {
              const stop = make("stop");
              stop.setAttribute("offset", stopSpec[0]);
              stop.setAttribute("stop-color", stopSpec[1]);
              if (stopSpec[2] != null) stop.setAttribute("stop-opacity", String(stopSpec[2]));
              grad.appendChild(stop);
            }
            defs.appendChild(grad);
          }
        }
        svg.appendChild(defs);
      }
      const resolveRef = (val) => {
        if (typeof val !== "string" || !val.startsWith("url(#") || !val.endsWith(")")) return val;
        const mapped = idMap.get(val.slice(5, -1));
        return mapped ? `url(#${mapped})` : val;
      };
      for (const layer of colorSpec.layers) {
        const path = make("path");
        path.setAttribute("d", layer.d);
        if (layer.fill) path.setAttribute("fill", resolveRef(layer.fill));
        if (layer.fillRule) path.setAttribute("fill-rule", layer.fillRule);
        if (layer.stroke) path.setAttribute("stroke", resolveRef(layer.stroke));
        if (layer.width != null) path.setAttribute("stroke-width", String(layer.width));
        if (layer.cap) path.setAttribute("stroke-linecap", layer.cap);
        if (layer.join) path.setAttribute("stroke-linejoin", layer.join);
        if (layer.dash) path.setAttribute("stroke-dasharray", layer.dash);
        if (layer.paintOrder) path.setAttribute("paint-order", layer.paintOrder);
        if (layer.strokeOpacity != null) path.setAttribute("stroke-opacity", String(layer.strokeOpacity));
        if (layer.opacity != null) path.setAttribute("opacity", String(layer.opacity));
        if (layer.transform) path.setAttribute("transform", layer.transform);
        svg.appendChild(path);
      }
      return svg;
    }
    const paths = SOURCE_GLYPHS[name] || STROKE_ICONS[name];
    if (!paths) throw new Error("알 수 없는 아이콘입니다: " + name);
    const make = typeof document.createElementNS === "function"
      ? (tag) => document.createElementNS(SVG_NS, tag)
      : (tag) => document.createElement(tag);
    const svg = make("svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.75");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "eo-icon");
    for (const d of paths) {
      const path = make("path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }

  function createIcon(document, name) {
    ensureIconData();
    const hasDefs = Boolean(COLOR_ICONS[name]?.defs?.length);
    if (!hasDefs && document && typeof document === "object") {
      const template = ICON_TEMPLATES.get(document)?.get(name);
      if (template && typeof template.cloneNode === "function") return template.cloneNode(true);
    }
    const built = buildIcon(document, name);
    if (!hasDefs && document && typeof document === "object" && typeof built.cloneNode === "function") {
      let cache = ICON_TEMPLATES.get(document);
      if (!cache) { cache = new Map(); ICON_TEMPLATES.set(document, cache); }
      cache.set(name, built.cloneNode(true));
    }
    return built;
  }

  const RENDERED_ICON = new WeakMap();
  // Replaces whatever the element showed (a glyph fallback) with the named drawing.
  function setIcon(document, el, name) {
    if (!el) return;
    const first = el.firstChild;
    if (RENDERED_ICON.get(el) === name && el.dataset.icon === name && first && el.childNodes.length === 1 && String(first.tagName || "").toLowerCase() === "svg") return;
    el.dataset.icon = name;
    while (el.firstChild) el.firstChild.remove();
    el.appendChild(createIcon(document, name));
    RENDERED_ICON.set(el, name);
  }
  function applyIcons(document, root) {
    const scope = root || document;
    for (const el of scope.querySelectorAll("[data-icon]")) {
      if (el.querySelector("svg")) continue;
      setIcon(document, el, el.dataset.icon);
    }
  }

  // The theme toggle shows the theme it would switch to, announced through its accessible name.
  function syncThemeToggle(document, theme) {
    const btn = document.getElementById("btn-theme-toggle");
    if (!btn) return;
    const dark = theme === "dark";
    const label = dark ? "라이트 모드로 전환" : "다크 모드로 전환";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    setIcon(document, btn, dark ? "sun" : "moon");
  }

  function hasIcon(name) {
    ensureIconData();
    return Boolean(Object.hasOwn(COLOR_ICONS, name) || Object.hasOwn(ICONS, name));
  }

  const ICONS_API = { createIcon, setIcon, applyIcons, syncThemeToggle, hasIcon };
  Object.defineProperty(ICONS_API, "ICONS", { enumerable: true, get() { ensureIconData(); return ICONS; } });
  host.__CONSORSOFFICE_ICONS__ = ICONS_API;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
