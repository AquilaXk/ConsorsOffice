(function (host) {
  "use strict";

  // The one icon set of the shell (PD-088). Every icon is a 24x24 stroke drawing built from plain
  // path data (no characters, no emoji, no external files) and inserted as an SVG element, so it
  // follows `currentColor` in both themes. Controls declare `data-icon="name"`; their accessible
  // name always comes from `aria-label` or visible text, never from the drawing.

  const SVG_NS = "http://www.w3.org/2000/svg";
  const circle = (cx, cy, r) =>
    "M" + (cx - r) + " " + cy + "a" + r + " " + r + " 0 1 0 " + 2 * r + " 0a" + r + " " + r + " 0 1 0 " + -2 * r + " 0";

  const ICONS = Object.freeze({
    save: ["M5 4h11l3 3v13H5z", "M8 4v5h7V4", "M8 20v-6h8v6"],
    undo: ["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-3"],
    redo: ["M15 14l5-5-5-5", "M20 9H10a6 6 0 0 0 0 12h3"],
    // Clean-room redraws of the clipboard, format painter and text direction commands, measured from the
    // reference window's rendered icons (screenshots only); the strokes keep the 24px drawing at full size.
    cut: ["M7 1.7L15 16.5", "M17 1.7L9 16.5", circle(7.67, 19, 2.8), circle(16.33, 19, 2.8)],
    copy: [
      "M2 22V7.4H14V22Z",
      "M10 5.7V2.8Q10 2 10.8 2H21.2Q22 2 22 2.8V15.7Q22 16.7 21 16.7H16.5",
      "M5.8 12.7H10.6",
      "M5.8 16.7H10.6",
    ],
    paste: [
      "M7 8.2V4.5Q7 3.7 7.8 3.7H11.8L12.4 1.9Q12.65 1.15 13.45 1.15H14.75Q15.55 1.15 15.8 1.9L16.4 3.7H20.4Q21.2 3.7 21.2 4.5V19.5Q21.2 20.3 20.4 20.3H15",
      "M2.8 9.5H13.7V22.6H2.8Z",
      "M5.1 13.7H11.4",
      "M5.1 16.2H11.4",
      "M5.1 18.7H11.4",
    ],
    table: ["M4 5h16v14H4z", "M4 10h16", "M4 15h16", "M10 5v14"],
    link: ["M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7L12 6.3", "M14 10a4 4 0 0 0-5.7 0L5 13.3a4 4 0 0 0 5.7 5.7l1.3-1.3"],
    header: ["M4 4h16v16H4z", "M4 9h16"],
    footnote: ["M5 5h14v10H5z", "M8 19h8", "M9 9h6"],
    find: ["M3 20l5-5", circle(14, 10, 5.5), "M11 10h6"],
    search: [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21"],
    "chevron-down": ["M5.5 9L12 15.5L18.5 9"],
    "chevron-up": ["M5.5 15L12 8.5L18.5 15"],
    "chevron-right": ["M9 5.5L15.5 12L9 18.5"],
    "arrow-right": ["M4.5 12H19.5", "M13 6L19.5 12L13 18"],
    // Clean-room 24x24 stroke icons for the format painter (PD-395) and copilot panel (PD-388, PD-475).
    paintbrush: [
      "M8.7 7L3 11L6 13.3L9.7 12L6.3 14.7L12.3 20.7L18 16.3",
      "M12.7 3.5C11.3 3.5 10.2 4.4 9.8 5.5C9.5 6.2 9.4 6.5 9.7 6.8L18.4 14.8C19.4 14.8 20.5 14 20.9 13C21.2 12.2 20.4 11.2 19.4 10.5C18.4 9.8 18.2 9.2 19 8.3C20 7.2 21 6.2 21.3 5.3C21.5 4.5 21.2 3.8 20.4 3.5C19.6 3.2 18.8 3.5 18.2 4.1C17.4 4.9 16.4 6 15.3 6C14.3 6 13.4 4.9 12.7 3.5Z",
    ],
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
    "text-cursor": ["M12 4.5V19.5", "M8.5 4.5H15.5", "M8.5 19.5H15.5", "M9.5 12H14.5"],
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
    "pen-tool": [
      "M12 3.5L18.5 14L15 17.5H9L5.5 14Z",
      "M9 17.5H15V20.5H9Z",
      "M12 3.5V11",
      circle(12, 12.5, 1.5),
    ],
    loader: [
      "M12 3V6.5",
      "M12 17.5V21",
      "M3 12H6.5",
      "M17.5 12H21",
      "M5.6 5.6L8.1 8.1",
      "M15.9 15.9L18.4 18.4",
      "M18.4 5.6L15.9 8.1",
      "M8.1 15.9L5.6 18.4",
    ],
    stop: ["M7 7h10v10H7z"],
    bold: ["M7 4h6a4 4 0 0 1 0 8H7z", "M7 12h7a4 4 0 0 1 0 8H7z"],
    italic: ["M10 4h8", "M6 20h8", "M15 4L9 20"],
    underline: ["M7 4v7a5 5 0 0 0 10 0V4", "M5 20h14"],
    strikethrough: ["M4 12h16", "M16 6.5C15 5 13.5 4.5 12 4.5c-2.5 0-4 1.2-4 3 0 4.5 8 2.5 8 7 0 1.8-1.7 3-4 3-2 0-3.7-.8-4.5-2.2"],
    superscript: ["M4 9l7 10", "M11 9L4 19", "M15 6a2 2 0 1 1 3.4 1.4L15 11h4"],
    subscript: ["M4 6l7 10", "M11 6L4 16", "M15 15a2 2 0 1 1 3.4 1.4L15 20h4"],
    "text-color": ["M6 16L12 4l6 12", "M8 12h8", "M5 20h14"],
    highlighter: ["M14 4l6 6-8 8H6v-6z", "M4 21h10"],
    "valign-top": ["M4 4h16", "M12 20V8", "M8 12l4-4 4 4"],
    "valign-middle": ["M4 12h16", "M12 3v6", "M9 6l3 3 3-3", "M12 21v-6", "M9 18l3-3 3 3"],
    "valign-bottom": ["M4 20h16", "M12 4v12", "M8 12l4 4 4-4"],
    "border-all": ["M4 4h16v16H4z", "M4 12h16", "M12 4v16"],
    "align-left": ["M4 6h16", "M4 10h10", "M4 14h16", "M4 18h10"],
    "align-center": ["M4 6h16", "M7 10h10", "M4 14h16", "M7 18h10"],
    "align-right": ["M4 6h16", "M10 10h10", "M4 14h16", "M10 18h10"],
    "align-justify": ["M4 6h16", "M4 10h16", "M4 14h16", "M4 18h16"],
    "align-distribute": ["M4 6h16", "M4 10h16", "M4 14h16", "M4 18h12", "M18 18h2"],
    "align-divide": ["M4 6h16", "M4 10h16", "M4 14h8", "M14 14h6", "M4 18h16"],
    "line-spacing": ["M9 6h11", "M9 12h11", "M9 18h11", "M4 8V4l-1.5 1.5", "M4 16v4l-1.5-1.5"],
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
    "paint-bucket": ["M7 4l9 9-6.5 6.5a2 2 0 0 1-2.8 0l-3.2-3.2a2 2 0 0 1 0-2.8z", "M5 8l4-4", "M19 14c1 1.6 2 3 2 4a2 2 0 0 1-4 0c0-1 1-2.4 2-4z"],
    pilcrow: ["M13 4v16", "M17 4v16", "M13 4H9a4 4 0 0 0 0 8h4", "M17 4h2"],
    "return-down": ["M18 5v8a4 4 0 0 1-4 4H6", "M10 13l-4 4 4 4"],
    "text-wrap": ["M4 6h16", "M4 12h12a4 4 0 0 1 0 8h-4", "M4 18h3", "M14 20l-2-2 2-2"],
    shape: ["M4 5h8v8H4z", circle(16.5, 16.5, 4.5)],
    "shape-circle": [circle(12, 12, 7.5)],
    "shape-triangle": ["M12 4L20.5 19H3.5Z"],
    "shape-line": ["M4 19L20 5"],
    "shape-arrow": ["M4 12H20", "M14 6L20 12L14 18"],
    "shape-star": ["M12 3.5l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.8l6-.8z"],
    "shape-rect": ["M4 6h16v12H4z"],
    "shape-round": ["M7 6h10a4.5 4.5 0 0 1 4.5 4.5v3A4.5 4.5 0 0 1 17 18H7a4.5 4.5 0 0 1-4.5-4.5v-3A4.5 4.5 0 0 1 7 6z"],
    "shape-diamond": ["M12 3l9 9-9 9-9-9z"],
    image: ["M4 5h16v14H4z", circle(9, 10, 1.5), "M5 17l5-5 3.5 3.5 2.5-2.5 3 4"],
    symbols: ["M5 8a5 5 0 0 1 10 0v8", "M5 16h10", "M19 8v10", "M16 10h6"],
    equation: ["M18 5H7l5.5 7L7 19h11"],
    footer: ["M4 4h16v16H4z", "M4 15h16"],
    endnote: ["M6 4h12v16H6z", "M9 8h6", "M9 12h6", "M9 16h6", "M4 20h16"],
    styles: ["M4 5h16v5H4z", "M4 14h4.5v5H4z", "M11 14h9v5h-9z"],
    stamp: ["M5 20h14", "M7 17h10v3H7z", "M9 14c0-2 1-3 1-5a2 2 0 1 1 4 0c0 2 1 3 1 5z"],
    currency: [circle(12, 12, 8.5), "M8 8l2 8 2-6 2 6 2-8", "M8.5 12h7"],
    "decimal-up": ["M4 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0", "M10 6h10", "M10 12h7", "M10 18h10", "M17 17v-4", "M15 15l2-2 2 2"],
    "decimal-down": ["M4 13.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0", "M10 6h10", "M10 12h7", "M10 18h10", "M17 13v4", "M15 17l2 2 2-2"],
    "zoom-in": [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21", "M10.5 8v5", "M8 10.5h5"],
    "zoom-out": [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21", "M8 10.5h5"],
    "fit-width": ["M4 4h16v16H4z", "M7.5 12h9", "M10 9.5L7.5 12l2.5 2.5", "M14 9.5L16.5 12l-2.5 2.5"],
    "fit-page": ["M4 8V4h4", "M16 4h4v4", "M20 16v4h-4", "M8 20H4v-4", "M8.5 7.5h7v9h-7z"],
    // Clean-room 24x24 status bar view switcher & fit-slide-to-window icons (spreadsheet, word processor, presentation).
    "fit-window": ["M4 9V4h5", "M4 4l5 5", "M15 4h5v5", "M20 4l-5 5", "M20 15v5h-5", "M20 20l-5-5", "M9 20H4v-5", "M4 20l5-5"],
    "view-normal": ["M4 5h16v14H4z", "M4 10h16", "M4 14.5h16", "M9.5 5v14", "M14.5 5v14"],
    "view-page-layout": ["M5 4h14v16H5z", "M5 8h14", "M5 13h14", "M10 8v12"],
    "view-page-break": ["M4 5h16v14H4z", "M12 5v3", "M12 10.5v3", "M12 16v3", "M4 12h3", "M10.5 12h3", "M17 12h3"],
    "view-reading": [
      "M3 6.5C3 5.7 3.7 5 4.5 5H9a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4.5A1.5 1.5 0 0 1 3 15.5z",
      "M21 6.5C21 5.7 20.3 5 19.5 5H15a3 3 0 0 0-3 3v11a2 2 0 0 1 2-2h5.5a1.5 1.5 0 0 0 1.5-1.5z",
    ],
    "view-print": ["M6 4h12v16H6z", "M9 8.5h6", "M9 12h6", "M9 15.5h4"],
    "view-slide-normal": ["M4 5h16v14H4z", "M9 5v14", "M4 9.5h5", "M4 14h5"],
    "view-slide-show": ["M4 5h16v10H4z", "M12 15v4", "M8.5 19h7", "M10.5 8.5l4 1.5-4 1.5z"],
    percent: ["M19 5L5 19", circle(7.5, 7.5, 2.5), circle(16.5, 16.5, 2.5)],
    plus: ["M12 4.5V19.5", "M4.5 12H19.5"],
    minus: ["M4.5 12H19.5"],
    "zoom-step-in": ["M8 12H16", "M12 8V16"],
    "zoom-step-out": ["M8 12H16"],
    close: ["M6 6l12 12", "M18 6L6 18"],
    sun: [circle(12, 12, 4), "M12 3v2", "M12 19v2", "M3 12h2", "M19 12h2", "M5.6 5.600l1.4 1.4", "M17 17l1.4 1.4", "M5.6 18.400L7 17", "M17 7l1.4-1.4"],
    moon: ["M20 14.500A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.500z"],
    file: ["M6 3h8l5 5v13H6z", "M14 3v5h5"],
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
    activity: ["M3 12h4l3-8 4 16 3-8h4"],
    ribbon: ["M4 5h16v5H4z", "M4 14h5v5H4z", "M12 14h8v5h-8z"],
    sidebar: ["M4 4h16v16H4z", "M9 4v16"],
    command: ["M9 9V6.500A2.5 2.5 0 1 0 6.5 9H9zm0 0h6m-6 0v6m6-6V6.500A2.5 2.5 0 1 1 17.5 9H15zm0 0v6m0 0h2.500a2.5 2.5 0 1 1-2.5 2.500V15zm0 0H9m0 0H6.500A2.5 2.5 0 1 0 9 17.500V15z"],
    shield: ["M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z"],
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
    cursor: ["M5 4l6 15 2.4-5.2L19 11z", "M13.4 13.8l4.6 4.6"],
    "text-box": ["M4 5h16v14H4z", "M8 9h8", "M12 9v6"],
    "chart-bar": ["M4 20h16", "M7 17v-5", "M12 17V7", "M17 17v-9"],
    "connect-ortho": ["M4 6h4v4H4z", "M16 14h4v4h-4z", "M8 8h4v8h4"],
    "connect-curved": ["M4 6h4v4H4z", "M16 14h4v4h-4z", "M8 8c5 0 3 8 8 8"],
    "layers-front": ["M8 4h12v12H8z", "M4 12h4v8h8v-4"],
    "layers-back": ["M4 8h11v11H4z", "M9 8V4h11v11h-5"],
    grid: ["M4 4h16v16H4z", "M4 9.33h16", "M4 14.67h16", "M9.33 4v16", "M14.67 4v16"],
    ruler: ["M3 8h18v8H3z", "M7 8v4", "M11 8v3", "M15 8v4", "M19 8v3"],
    "arrow-left": ["M19 12H5", "M11 18l-6-6 6-6"],
    monitor: ["M4 5h16v11H4z", "M9 20h6", "M12 16v4"],
    "new-document": ["M6 3h8l4 4v14H6z", "M14 3v4h4", "M12 11v6", "M9 14h6"],
    font: ["M5 19L10 5h4l5 14", "M7.5 14h9"],
    paragraph: ["M9 5h11", "M9 10h11", "M9 15h11", "M9 20h11", "M4 5h2.5a3 3 0 0 1 0 6H4z"],
    autocomplete: ["M4 6h16", "M4 12h10", "M4 18h7", "M15 15l2.5 2.5L22 13"],
    bookmark: ["M7 4h10v16l-5-3.5L7 20z"],
    calendar: ["M5 5h14v15H5z", "M5 9.5h14", "M9 3.5v3", "M15 3.5v3"],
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
  });

  function createIcon(document, name) {
    const paths = ICONS[name];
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

  // Replaces whatever the element showed (a glyph fallback) with the named drawing.
  function setIcon(document, el, name) {
    if (!el) return;
    el.dataset.icon = name;
    while (el.firstChild) el.firstChild.remove();
    el.appendChild(createIcon(document, name));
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

  host.__EASYOFFICE_ICONS__ = { ICONS, createIcon, setIcon, applyIcons, syncThemeToggle };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
