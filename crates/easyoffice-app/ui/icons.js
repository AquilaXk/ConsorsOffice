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
    undo: ["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-3"],
    redo: ["M15 14l5-5-5-5", "M20 9H10a6 6 0 0 0 0 12h3"],
    // Clean-room redraws of the clipboard, format painter and text direction commands, measured from the
    // reference window's rendered icons (screenshots only); the strokes keep the 24px drawing at full size.
    // The clipboard and brush commands are multi-colour pictograms in COLOR_ICONS below.
    table: ["M4 4.5h16v15H4z", "M9.33 4.5v15", "M14.67 4.5v15", "M4 9.5h16", "M4 14.5h16"],
    link: ["M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7L12 6.3", "M14 10a4 4 0 0 0-5.7 0L5 13.3a4 4 0 0 0 5.7 5.7l1.3-1.3"],
    header: ["M4 4h16v16H4z", "M4 9h16"],
    footnote: ["M5 5h14v10H5z", "M8 19h8", "M9 9h6"],
    find: ["M3 20l5-5", circle(14, 10, 5.5), "M11 10h6"],
    search: [circle(10.5, 10.5, 6.5), "M15.5 15.5L21 21"],
    "chevron-down": ["M5.5 9L12 15.5L18.5 9"],
    "chevron-up": ["M5.5 15L12 8.5L18.5 15"],
    "chevron-right": ["M9 5.5L15.5 12L9 18.5"],
    "arrow-right": ["M4.5 12H19.5", "M13 6L19.5 12L13 18"],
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
    "align-divide": ["M4 6h16", "M4 10h16", "M4 14h8", "M14 14h6", "M4 18h16"],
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
    "paint-bucket": ["M7 4l9 9-6.5 6.5a2 2 0 0 1-2.8 0l-3.2-3.2a2 2 0 0 1 0-2.8z", "M5 8l4-4", "M19 14c1 1.6 2 3 2 4a2 2 0 0 1-4 0c0-1 1-2.4 2-4z"],
    pilcrow: ["M13 4v16", "M17 4v16", "M13 4H9a4 4 0 0 0 0 8h4", "M17 4h2"],
    "return-down": ["M18 5v8a4 4 0 0 1-4 4H6", "M10 13l-4 4 4 4"],
    "text-wrap": ["M4 6h16", "M4 12h12a4 4 0 0 1 0 8h-4", "M4 18h3", "M14 20l-2-2 2-2"],
    autocomplete: ["M5 8.5H17Q19 8.5 19 10.5V15Q19 17 17 17H5Q3 17 3 15V10.5Q3 8.5 5 8.5Z", "M6.5 12.7H6.6", "M9.5 12.7H9.6", "M12.5 12.7H12.6", "M17.5 6.5L20.5 3.5", "M17.5 3.5H20.5V6.5"],
    "shape-callout": ["M4.5 5H19.5V15.5H11L7 19.5V15.5H4.5Z"],
    "shape-circle": [circle(12, 12, 7.5)],
    "shape-triangle": ["M12 4L20.5 19H3.5Z"],
    "shape-line": ["M5 5L19 19"],
    "shape-arrow": ["M5 5L19 19", "M19 11V19H11"],
    "shape-star": ["M12 3.5l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.8l6-.8z"],
    "shape-rect": ["M4.5 5H19.5V19H4.5Z"],
    "shape-round": ["M6.5 5H17.5A2.5 2.5 0 0 1 20 7.5V16.5A2.5 2.5 0 0 1 17.5 19H6.5A2.5 2.5 0 0 1 4 16.5V7.5A2.5 2.5 0 0 1 6.5 5Z"],
    "shape-diamond": ["M12 3.5L20.5 12L12 20.5L3.5 12Z"],
    "shape-right-arrow": ["M4 9H13V5.5L20 12L13 18.5V15H4Z"],
    "shape-left-arrow": ["M20 9H11V5.5L4 12L11 18.5V15H20Z"],
    "shape-round-callout": ["M6.5 5H17.5A2.5 2.5 0 0 1 20 7.5V13.5A2.5 2.5 0 0 1 17.5 16H11L7 19.5V16H6.5A2.5 2.5 0 0 1 4 13.5V7.5A2.5 2.5 0 0 1 6.5 5Z"],
    "shape-cloud-callout": ["M7 15.5A3.4 3.4 0 0 1 7.6 8.8A4.6 4.6 0 0 1 16.4 8.2A3.6 3.6 0 0 1 17.4 15.5Z", "M9.5 15.5L7.5 19.5L12 16.4"],
    "shape-diagonal-line": ["M4 19L20 5"],
    "shape-diagonal-arrow": ["M4 19L18 6.7", "M13 6L19 6L19 12"],
    "shape-double-arrow": ["M4 12H20", "M8 8.5L4 12L8 15.5", "M16 8.5L20 12L16 15.5"],
    "shape-elbow-connector": ["M4 16H12V8H20"],
    "shape-elbow-arrow": ["M4 16H12V8H19", "M16 5L20 8L16 11"],
    "shape-curved-arrow": ["M4 17Q7 6 19 10", "M15 5.5L20 10.2L14 12.5"],
    "shape-uturn-arrow": ["M7 19V10A4.5 4.5 0 0 1 16 10V17", "M12.5 13.5L16 18L19.5 13.5"],
    "shape-curved-connector": ["M4 17Q7 6 20 10"],
    "shape-arc": ["M4 18Q12 3 20 18"],
    "shape-wave": ["M4 13C7 6 9 6 12 13S17 20 20 13"],
    "shape-cloud": ["M7 16A3.5 3.5 0 0 1 7.6 9A4.8 4.8 0 0 1 16.6 8.4A3.8 3.8 0 0 1 17.5 16Z"],
    "shape-parallelogram": ["M8 5H21L16 19H3Z"],
    "shape-trapezoid": ["M8 5H17L21 19H4Z"],
    "shape-pentagon": ["M12 3.5L20.5 9.7L17.3 19.5H6.7L3.5 9.7Z"],
    "shape-hexagon": ["M7.5 4H16.5L21 12L16.5 20H7.5L3 12Z"],
    "shape-heptagon": ["M12 3.5L19.4 7.6L21 15.7L16 21H8L3 15.7L4.6 7.6Z"],
    "shape-octagon": ["M8 3.5H16L20.5 8V16L16 20.5H8L3.5 16V8Z"],
    "shape-star4": ["M12 3.5L14.6 9.4L20.5 12L14.6 14.6L12 20.5L9.4 14.6L3.5 12L9.4 9.4Z"],
    "shape-star6": ["M12 3.5L14.4 8.1L19.5 7.4L17.2 12L19.5 16.6L14.4 15.9L12 20.5L9.6 15.9L4.5 16.6L6.8 12L4.5 7.4L9.6 8.1Z"],
    "shape-star8": ["M12 3.5L14 8.2L18.5 6.5L16.8 11L21.5 13L16.8 15L18.5 19.5L14 17.8L12 21.5L10 17.8L5.5 19.5L7.2 15L2.5 13L7.2 11L5.5 6.5L10 8.2Z"],
    "shape-cross": ["M9 4H15V9H20V15H15V20H9V15H4V9H9Z"],
    "shape-plus": ["M10.5 4H13.5V10.5H20V13.5H13.5V20H10.5V13.5H4V10.5H10.5Z"],
    "shape-chevron": ["M4 5H10L14 12L10 19H4L8 12Z"],
    "shape-plaque": ["M6.5 5H17.5L20 12L17.5 19H6.5L4 12Z"],
    "text-vertical": ["M4 5h16v14H4z", "M9 8h6", "M9 11h6", "M9 14h6", "M12 8v8"],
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
    "view-outline": ["M4 5h16v14H4z", "M8 8.5h9", "M6 8.5h.5", "M8 12h9", "M6 12h.5", "M8 15.5h6", "M6 15.5h.5"],
    "view-sorter": ["M4 5h7v6H4z", "M13 5h7v6h-7z", "M4 13h7v6H4z", "M13 13h7v6h-7z", "M6 8h3", "M15 8h3", "M6 16h3", "M15 16h3"],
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
    // Clean-room slide animation tab controls: circular play, boxed list, overlapping circles with a plus, window.
    "anim-preview": [circle(12, 12, 8.5), "M10 8.2L15.8 12L10 15.8Z"],
    "anim-effect-options": [
      "M4 5h16v14H4z",
      circle(8, 9, 0.9),
      "M11 9h6",
      circle(8, 12, 0.9),
      "M11 12h6",
      circle(8, 15, 0.9),
      "M11 15h6",
    ],
    "anim-add": [
      circle(9.5, 11, 5.5),
      "M13.8 6.4A5.5 5.5 0 0 1 13.8 15.6",
      "M18.5 13.5V19.5",
      "M15.5 16.5H21.5",
    ],
    "anim-window": [
      "M4 4h16v16H4z",
      circle(10.2, 11.2, 3.4),
      "M13.9 8.1A4.2 4.2 0 0 1 13.9 14.3",
    ],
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

  const COLOR_ICONS = ({
    // Clipboard and brush redraws measured from the reference screenshots (orange #f3852c, brown #41320b,
    // warm white #e5e5eb, grey #6f6f6f, dark board fill #1a1a1b). The same drawing paints in both themes.
    paste: {
      layers: [
        { d: "M7.2 5.4H20.4Q21.2 5.4 21.2 6.2V19.6Q21.2 20.4 20.4 20.4H7.2Q6.4 20.4 6.4 19.6V6.2Q6.4 5.4 7.2 5.4Z", fill: "#1a1a1b", stroke: "#f3852c", width: 1.35, join: "round" },
        { d: "M7.7 6.5H19.9Q20.1 6.5 20.1 6.7V19.1Q20.1 19.3 19.4 19.3H7.7Q7.5 19.3 7.5 19.1V6.7Q7.5 6.5 7.7 6.5Z", fill: "none", stroke: "#e5e5eb", width: 0.75, join: "round" },
        { d: "M11.4 5.7V4.3H12.2L12.6 2.8Q12.75 2.1 13.45 2.1H14.75Q15.45 2.1 15.6 2.8L16 4.3H16.8V5.7Z", fill: "#41320b", stroke: "#f3852c", width: 1.25, join: "round" },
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
        { d: "M8.7 7L3 11L6 13.3L9.7 12L6.3 14.7L12.3 20.7L18 16.3Z", fill: "#6d4930", stroke: "#f3852c", width: 1.4, join: "round" },
        { d: "M12.7 3.5C11.3 3.5 10.2 4.4 9.8 5.5C9.5 6.2 9.4 6.5 9.7 6.8L18.4 14.8C19.4 14.8 20.5 14 20.9 13C21.2 12.2 20.4 11.2 19.4 10.5C18.4 9.8 18.2 9.2 19 8.3C20 7.2 21 6.2 21.3 5.3C21.5 4.5 21.2 3.8 20.4 3.5C19.6 3.2 18.8 3.5 18.2 4.1C17.4 4.9 16.4 6 15.3 6C14.3 6 13.4 4.9 12.7 3.5Z", fill: "#b56f28", stroke: "#ffb666", width: 1.2, join: "round" },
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
    // DOC layout tab: reference page/object pictograms with blue/green/red accents on a dark page plate.
    "layout-margins": { layers: [ink("M5.5 2.5H18.5V21.5H5.5Z", 1.6), ink2("M8.5 6.5H15.5V17.5H8.5Z", BLUE, 1.5), ink2("M8.5 4.2V6.5 M15.5 4.2V6.5 M8.5 17.5V19.8 M15.5 17.5V19.8 M7 9.5H8.5 M7 15H8.5 M15.5 9.5H17 M15.5 15H17", BLUE, 1.3)] },
    "layout-orientation": { layers: [ink("M5 3.5H11V14H5Z", 1.6), ink("M8.5 8.5H19.5V16L16.5 19.5H8.5Z", 1.6), ink("M16.5 19.5V16H19.5", 1.4)] },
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
    shading: { layers: [shape("M8.2 4.2L18.6 9.6L15.4 16L5 10.6Z", PAL, INK, 1.6), fill("M8.2 4.2L12.2 2.6L20.4 6.8L18.6 9.6Z", MUTED), shape("M4 20H20V22H4Z", "#1a1a1b", MUTED, 0.9)] },
    "list-bullet": { layers: [fill(circle(5, 6.5, 1.55), BLUE), ink("M9.5 6.5H20.5", 1.8), fill(circle(5, 12, 1.55), BLUE), ink("M9.5 12H20.5", 1.8), fill(circle(5, 17.5, 1.55), BLUE), ink("M9.5 17.5H20.5", 1.8)] },
    "list-ordered": { layers: [ink2("M4.2 6.4V11 M3.4 6.5L4.4 5.7", BLUE, 1.35), ink2("M10.5 6.5H20.5", INK, 1.8), ink2("M3.4 13C3.4 11.8 5.8 11.8 5.8 13.4C5.8 14.7 3.4 15.6 3.4 16.5H5.9", BLUE, 1.35), ink2("M10.5 12H20.5", INK, 1.8), ink2("M3.5 18.6C5.5 18 6.3 19.3 5.5 20.1C6.7 20.5 6.3 22.2 3.6 21.7", BLUE, 1.35), ink2("M10.5 17.5H20.5", INK, 1.8)] },
    "list-multilevel": { layers: [fill(circle(4.5, 6.5, 1.35), BLUE), ink2("M8.5 6.5H20", INK, 1.8), ink2("M6.8 11.6H8.6", BLUE, 1.35), ink2("M10.5 12H20", INK, 1.8), ink2("M8.8 17.5H12V21.5H8.8Z M8.8 17.5H10.4A1.4 1.4 0 0 1 10.4 20.3 M8.8 19H11", BLUE, 1.3), ink2("M14 17.5H20", INK, 1.8)] },
    "ribbon-collapse": { layers: [ink("M6 4V20 M6 4H13.5 M6 20H13.5", 1.6), ink2("M11.8 9.5L16.2 12L11.8 14.5", MUTED, 1.5)] },
    "indent-decrease": { layers: [ink("M4 5H20 M11 10H20 M11 14H20 M4 19H20", 1.7), ink2("M10 12H3 M5.5 9.5L3 12L5.5 14.5", BLUE, 1.6)] },
    "indent-increase": { layers: [ink("M4 5H20 M11 10H20 M11 14H20 M4 19H20", 1.7), ink2("M3 12H10 M7.5 9.5L10 12L7.5 14.5", BLUE, 1.6)] },
    "text-direction": { layers: [ink("M5.5 5V19 M18.5 5V19", 1.7), ink2("M15.2 9H8.8 M10.8 7L8.8 9L10.8 11", BLUE, 1.6), ink2("M8.8 15H15.2 M13.2 13L15.2 15L13.2 17", BLUE, 1.6)] },
    "align-distribute": { layers: [ink("M3.5 8V20 M20.5 8V20 M5.5 11H18.5 M5.5 14.5H18.5 M5.5 18H18.5", 1.7), ink2("M4 4.8H20 M7 2.8L4 4.8L7 6.8 M17 2.8L20 4.8L17 6.8", BLUE, 1.5)] },
    "line-spacing": { layers: [ink("M10 6H20 M10 12H20 M10 18H20", 1.8), ink2("M5 4.5V19.5 M3.2 6.7L5 4.5L6.8 6.7 M3.2 17.3L5 19.5L6.8 17.3", BLUE, 1.5)] },
    subscript: { layers: [ink("M3.5 6.5L9.5 16 M9.5 6.5L3.5 16", 1.7), ink2("M15.4 16.2V21.4 M14 17.2L15.4 16", RED, 1.7)] },
    superscript: { layers: [ink("M3.5 8L9.5 17.5 M9.5 8L3.5 17.5", 1.7), ink2("M15.4 8.4V3.2 M14 4.2L15.4 3.2", RED, 1.7)] },
    "text-color": { layers: [ink("M5 17.5L10.7 4.5H13.3L19 17.5 M7.5 13.2H16.5", 1.7), fill("M4.5 19.4H19.5V22.2H4.5Z", RED)] },
    highlighter: { layers: [ink("M5 14.8L8.2 7.2H10.2L13.4 14.8 M6.2 12H12.2", 1.4), shape("M13.4 10.8L17.2 7L20 9.8L16.2 13.6Z", PAL, GREEN_L, 1.5), fill("M13.4 10.8L16.2 13.6L13.8 16.2L11 13.4Z", ORANGE), fill("M7 18.8H20V22.2H7Z", YELLOW)] },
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
    "pen-lasso": { layers: [ink2("M12 4.5A7.5 7.5 0 1 0 14.5 19", MUTED, 1.4), ink2("M12 4.5A7.5 7.5 0 0 1 19.5 12", MUTED, 1.4), ink2("M14.5 19L10.5 21L12.5 17", INK, 1.4)] },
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
    "slide-new": { layers: [ink("M3.5 5H20.5V19H3.5Z", 1.6), ink("M8 8H16V11H8Z", 1.4), ink2("M8 14H16", MUTED, 1.3)] },
    "slide-duplicate": { layers: [ink("M3.5 4H15V13.5H3.5Z", 1.5), fill("M9 8.5H20.5V20H9Z", PAL), ink("M9 8.5H20.5V20H9Z", 1.6), ink2("M12 12H17.5 M12 15H17.5", MUTED, 1.2)] },
    "slide-delete": { layers: [ink("M3.5 6H17V19H3.5Z", 1.6), ink2("M7 10H13.5 M7 13.5H13.5", MUTED, 1.3), ink2("M15 6.5L20.5 12 M20.5 6.5L15 12", RED, 1.8)] },
    "slide-move-up": { layers: [ink("M5 12.5H19V20H5Z", 1.5), ink2("M12 10V3.5 M8.8 6.7L12 3.5L15.2 6.7", BLUE, 1.7)] },
    "slide-move-down": { layers: [ink("M5 4H19V11.5H5Z", 1.5), ink2("M12 14V20.5 M8.8 17.3L12 20.5L15.2 17.3", BLUE, 1.7)] },
    "text-box": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink("M7 7H13.5 M10.2 7V11.5", 1.4), ink2("M7 14H17 M7 16.8H17", BLUE, 1.4)] },
    image: { layers: [shape("M4.5 5H19.5V19H4.5Z", SKY, INK, 1.5), fill("M5.5 18L10 11.5L13.5 15L16 12.5L19 18Z", GREEN), ink("M4.5 5H19.5V19H4.5Z", 1.6), fill(circle(16, 8.5, 1.4), YELLOW)] },
    "chart-bar": { layers: [shape("M5 19V14H7.5V19Z", GREEN, GREEN, 1), shape("M9.5 19V8H12V19Z", NAVY, BLUE_L, 1.1), shape("M14 19V5H16.5V19Z", NAVY, BLUE_L, 1.1), ink("M4 19.5H20.5", 1.4)] },
    "chart-column": { layers: [shape("M5 19V11H8V19Z", NAVY, BLUE_L, 1), shape("M10.5 19V6H13.5V19Z", NAVY, BLUE_L, 1), shape("M16 19V13H19V19Z", GREEN, GREEN, 1), ink("M4 19.5H20.5", 1.3)] },
    "chart-stock": { layers: [ink("M7 5V19 M12 4V20 M17 6V18", 1.5), ink2("M5.5 8H8.5 M10.5 10H13.5 M15.5 8H18.5", BLUE, 1.8), ink("M5 16H9 M10 14H14 M15 12H19", 1.3)] },
    "chart-radar": { layers: [ink("M12 4L19 16H5Z M12 4V16 M5 16L19 16 M8.5 10L15.5 10", 1.3), ink2("M12 6L17 15H7Z", BLUE, 1.4)] },
    "chart-line": { layers: [ink("M4 18.5H20.5 M4 18.5V5.5", 1.4), ink2("M6 15L10 10L13.5 12.5L18.5 7", GREEN_L, 1.8)] },
    "chart-area": { layers: [ink("M4 18.5H20.5 M4 18.5V5.5", 1.4), fill("M4.5 16L9 10L13 13L19 7V18.5H4.5Z", "#2f5ea8"), ink2("M4.5 16L9 10L13 13L19 7", BLUE_L, 1.5)] },
    "chart-pie": { layers: [fill("M11 6A7 7 0 1 0 18 13H11Z", NAVY), ink2("M11 6A7 7 0 1 0 18 13H11Z", BLUE_L, 1.4), ink2("M11 4A8 8 0 0 1 19 12H11Z", BLUE, 1.5)] },
    "chart-scatter": { layers: [ink("M4 18.5H20.5 M4 18.5V5.5", 1.4), fill(circle(8, 14, 1.6), BLUE), fill(circle(12, 10, 1.6), GREEN_L), fill(circle(16, 13, 1.6), BLUE_L), fill(circle(15, 7, 1.5), MUTED)] },
    "slideshow-start": { layers: [ink("M4 5H20V16H4Z", 1.6), ink("M9 20H15 M12 16V20", 1.4), fill(circle(6.5, 17.5, 3.6), ORANGE), fill("M5.7 15.6L8.5 17.5L5.7 19.4Z", PAL)] },
    "slideshow-current": { layers: [ink("M4 5H20V16H4Z", 1.6), ink("M8 19.5H16 M12 16V19.5", 1.4), fill("M4 4.5H20V6.3H4Z", BLUE)] },
    "presenter-tools": { layers: [ink("M4 5H16V15H4Z", 1.6), ink("M8 19H12 M10 15V19", 1.4), ink("M17 8H21V17H17Z", 1.4), ink2("M18.5 11H19.5 M18.5 14H19.5", BLUE, 1.5)] },
    "hide-slide": { layers: [ink("M5 7V5H7 M17 5H19V7 M19 17V19H17 M7 19H5V17 M9.5 5H14.5 M9.5 19H14.5", 1.4), ink2("M5 12C7 8.8 9.4 7.5 12 7.5C14.6 7.5 17 8.8 19 12C17 15.2 14.6 16.5 12 16.5C9.4 16.5 7 15.2 5 12Z", ORANGE, 1.4), fill(circle(12, 12, 1.8), ORANGE), ink2("M4.5 19.5L19.5 4.5", ORANGE, 1.6)] },
    "slide-size": { layers: [ink("M5.5 5H18.5V18H5.5Z", 1.6), ink2("M5.5 3H18.5 M5.5 2V4 M18.5 2V4 M4 5V18 M3 5H5 M3 18H5", BLUE, 1.4), ink2("M9 9H15V14H9Z", MUTED, 1.2)] },
    "slide-background": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink2("M7 16L15 8L17 10L9 18H7Z", BLUE, 1.4), ink2("M13 10L15 8", MUTED, 1.2)] },
    "slide-colors": { layers: [ink("M5 4.5H19V19.5H5Z", 1.6), fill("M6.2 6H17.8V10H6.2Z", NAVY), ink2("M6.2 6H17.8V10H6.2Z", BLUE_L, 1.1), ink2("M6.2 13H17.8 M6.2 16.5H17.8", BLUE, 1.4)] },
    "anim-play": { layers: [fill(circle(12, 12, 9.2), "#b8402f"), fill("M9.8 7.8L16.8 12L9.8 16.2Z", PAL)] },
    "slide-layout": { layers: [ink("M3.5 5H20.5V19H3.5Z", 1.6), ink2("M6.5 7.5H10V11.5H6.5Z M13.5 7.5H17.5V16.5H13.5Z M6.5 14H10V16.5H6.5Z", BLUE, 1.4), fill("M16.5 13.5H21.5V18.5H16.5Z", PAL), fill("M18.7 14.8H19.4V17.2H18.7Z M17.5 16H20.6V16.7H17.5Z", GREEN)] },
    "slide-reset": { layers: [ink("M4.5 5H19.5V18H4.5Z", 1.5), ink2("M5 14.5C5 10.5 8 8 12 8C15 8 17.5 9.8 18.8 12.4", RED, 1.7), ink2("M19.5 8.5V12.8H15.2", RED, 1.7)] },
    "slide-background-style": { layers: [fill("M4.5 5H17.5V18H4.5Z", SKY), ink("M4.5 5H17.5V18H4.5Z", 1.5), fill("M16 11.5L18.5 9L21 11.5L18.5 14Z", ORANGE), ink2("M18.5 13.5V19.5", ORANGE, 2.2), ink2("M8 15L12.5 10.5", BLUE, 1.2)] },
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
    "artspace-library": { layers: [shape("M4 5.5H8V19.5H4Z", BLUE, NAVY, 1.2), shape("M8.5 4.5H12.5V19.5H8.5Z", GREEN_L, NAVY, 1.2), shape("M13 6H17V19.5H13Z", ORANGE, NAVY, 1.2), fill("M17.5 8H20.5V19.5H17.5Z", PAL), ink2("M17.5 8H20.5V19.5H17.5Z", RED, 1.2), fill("M18.5 4H20.2V6.4H18.5Z", YELLOW)] },
    "artspace-glass": { layers: [shape("M4 5H20V19H4Z", "#c9dcf6", "#7aa2d8", 1.4), fill("M5.5 6.5H18.5V17.5H5.5Z", "#eef5ff"), ink2("M7 16L13.5 8.5 M10.5 16.5L16.5 10", "#9cbce6", 1.3), fill(circle(15.5, 8.5, 1.2), ORANGE), shape("M4 5L9 10V19H4Z", "var(--ui-surface)", "var(--ui-surface)", 0.8)] },
    "artspace-neu": { layers: [shape("M4 4.5H20V19.5H4Z", "#e3e8ee", "#aab4c0", 1.4), shape("M6 6.5H18V17.5H6Z", "#f4f7fb", "#ffffff", 1), ink2("M6 17.5H18 M18 6.5V17.5", "#8894a3", 1.3), fill(circle(14.5, 10, 1.6), BLUE)] },
    "artspace-resources": { layers: [shape("M4 8L12 4.5L20 8V17.5L12 21L4 17.5Z", "#d8a13c", "#8c5e18", 1.3), fill("M4 8L12 11.5L20 8V17.5L12 21L4 17.5Z", "#f3c05b"), ink("M4 8L12 11.5L20 8 M12 11.5V21", 1.3), fill("M8 5.2L9.2 7.6L11.8 8.1L9.8 9.8L10.2 12.2L8 11L5.8 12.2L6.2 9.8L4.2 8.1L6.8 7.6Z", PAL), ink2("M8 5.2L9.2 7.6L11.8 8.1L9.8 9.8L10.2 12.2L8 11L5.8 12.2L6.2 9.8L4.2 8.1L6.8 7.6Z", ORANGE, 1)] },
    "artspace-guide": { layers: [shape("M4 5H11V19.5H4Z", SKY, BLUE, 1.3), shape("M13 5H20V19.5H13Z", PAL, BLUE, 1.3), ink2("M12 5V19.5", BLUE_L, 1.1), ink2("M6 8H9 M6 11H9 M6 14H8", BLUE, 1.2), ink2("M15 14L17 11.5L18.8 13.5", GREEN, 1.6), fill(circle(17, 8.8, 1.3), ORANGE)] },
    "slide-effects": { layers: [ink("M12 4L19 8V16L12 20L5 16V8Z", 1.6), ink("M5 8L12 12L19 8 M12 12V20", 1.4), ink2("M12 4V12", BLUE, 1.3)] },
    "laser-pointer": { layers: [shape("M7 4L18 12.5L13.2 13.6L15.5 19.2L13.2 20.2L10.8 14.4L7 17Z", PAL, INK, 1.4), fill(circle(18.5, 5, 2), RED)] },
    // Insert/reference/review ribbon pictograms.
    "new-page": { layers: [ink("M5.5 2.5H16L19 5.5V21.5H5.5Z", 1.6), ink("M16 2.5V5.5H19", 1.4)] },
    video: { layers: [ink("M3.5 6H20.5V18H3.5Z", 1.6), ink("M7 6V18 M17 6V18", 1.3), ink2("M4.4 8H6.2 M4.4 11H6.2 M4.4 14H6.2 M17.8 8H19.6 M17.8 11H19.6 M17.8 14H19.6", MUTED, 1.2), fill("M10.2 9.2L14.5 12L10.2 14.8Z", BLUE_L)] },
    audio: { layers: [ink("M4.5 9.5H8L12.5 5.5V18.5L8 14.5H4.5Z", 1.6), ink2("M15 9A4 4 0 0 1 15 15 M17 6.5A7 7 0 0 1 17 17.5", INK, 1.5)] },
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
    "cell-insert": { layers: [ink("M3.5 4.5H13.5V14.5H3.5Z M3.5 9.5H13.5 M8.5 4.5V14.5", 1.4), fill("M4.5 5.5H7.5V8.5H4.5Z", GREEN), ink2("M17 6V12.5 M13.8 9.2H20.2", GREEN_L, 1.8)] },
    "cell-delete": { layers: [ink("M3.5 4.5H13.5V14.5H3.5Z M3.5 9.5H13.5 M8.5 4.5V14.5", 1.4), fill("M4.5 5.5H7.5V8.5H4.5Z", "#7a2b27"), ink2("M15 7L20.5 12.5 M20.5 7L15 12.5", RED, 1.8)] },
    "cell-format": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink2("M7.5 8H10V10.5H7.5Z M7.5 13.5H10V16H7.5Z M12.5 9.2H16.5 M12.5 14.8H16.5", BLUE, 1.4)] },
    "cell-format-home": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9.5H19.5 M4.5 14.5H19.5 M9.5 4.5V19.5 M14.5 4.5V19.5", 1.4), fill("M9.5 9.5H14.5V14.5H9.5Z", GREEN), ink2("M9.5 9.5H14.5V14.5H9.5Z", GREEN_L, 1.1)] },
    "clear-contents": { layers: [ink2("M7.5 13.5L12 9L18 15L14 19H10Z", ORANGE, 1.5), fill("M9.7 15.5L11.8 13.4L14.2 15.8L12 18H10.8Z", RED), ink2("M6 7.5L10.5 12", MUTED, 1.2), fill(circle(5.8, 6.2, 1.3), MUTED), fill(circle(9.4, 10.2, 1.3), MUTED)] },
    "merge-cells": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9H19.5 M4.5 15H19.5 M9.3 4.5V19.5 M14.7 4.5V19.5", 1.4), fill("M5.5 10H18.5V14H5.5Z", NAVY), ink2("M5.5 10H18.5V14H5.5Z", BLUE_L, 1.1)] },
    "cell-wrap": { layers: [ink("M4.5 6H14 M4.5 10H14 M4.5 14H11 M4.5 18H9", 1.5), ink2("M17.5 5V17 M14.5 14L17.5 17L20.5 14", BLUE, 1.6)] },
    "conditional-format": { layers: [ink("M5 5H19V19H5Z M5 9.7H19 M5 14.3H19 M9.7 5V19 M14.3 5V19", 1.4), fill("M10.7 10.7H13.3V13.3H10.7Z", GREEN), fill("M6.2 6.2H8.7V8.7H6.2Z", ORANGE), fill("M15.3 15.3H17.8V17.8H15.3Z", RED)] },
    "sort-asc": { layers: [ink2("M3 12L6 4L9 12 M4.2 9.5H7.8", BLUE, 1.5), ink("M10.5 4.5H15.5L10.5 11.5H15.5", 1.5), ink2("M19 4V19 M16.5 16.5L19 19L21.5 16.5", INK, 1.5)] },
    "sort-desc": { layers: [ink("M3 4.5H8L3 11.5H8", 1.5), ink2("M10.5 12L13.5 4L16.5 12 M11.7 9.5H15.3", BLUE, 1.5), ink2("M19 4V19 M16.5 16.5L19 19L21.5 16.5", INK, 1.5)] },
    "sort-az": { layers: [ink("M4.5 4.5H17.5V19.5H4.5Z", 1.5), ink2("M6.5 8.5L8.5 4.5L10.5 8.5 M7.2 7.2H9.8", BLUE, 1.2), ink("M12 5H15L12 9H15 M6.5 12H10L6.5 16H10", 1.2), ink2("M18.5 14V20 M16.8 18.2L18.5 20L20.2 18.2", INK, 1.4)] },
    filter: { layers: [shape("M3.5 5H20.5L14 12.5V19L10 17V12.5Z", "#25406a", BLUE_L, 1.5)] },
    "filter-clear": { layers: [shape("M3.5 5H18.5L12.5 12V18L9 16V12Z", "#3a3d40", MUTED, 1.4), ink2("M15 14L20.5 19.5 M20.5 14L15 19.5", RED, 1.7)] },
    "filter-reapply": { layers: [shape("M4.5 5H19.5L13.5 12V18L10 16V12Z", "#25406a", BLUE_L, 1.4), ink2("M20 15.5A3 3 0 1 0 18 18.2", BLUE, 1.4), ink2("M17.2 17.8L18 18.4L18.8 17.4", BLUE, 1.2)] },
    "data-validation": { layers: [ink("M4.5 4.5H15V15H4.5Z M4.5 9H15 M9.5 4.5V15", 1.4), fill(circle(16.5, 16, 4), PAL), ink2(circle(16.5, 16, 3.8), GREEN, 1.4), ink2("M14.8 16L16 17.2L18.4 14.6", GREEN, 1.5)] },
    "sheet-group": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9.5H19.5 M4.5 14.5H19.5", 1.4), ink2("M15 4.5V9.5 M12 7H18", BLUE, 1.5)] },
    "sheet-ungroup": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9.5H19.5 M4.5 14.5H19.5", 1.4), ink2("M15 4.5V9.5", RED, 1.5), ink2("M12 7H18", BLUE, 1.5)] },
    "outline-show": { layers: [ink("M9 5H20 M9 10H20 M9 14.5H20 M9 19H20", 1.4), ink2("M3 5H6 M4.5 3.5V6.5 M3 14.5H6 M4.5 13V16", BLUE, 1.4)] },
    "outline-hide": { layers: [ink("M9 5H20 M9 10H20 M9 14.5H20 M9 19H20", 1.4), ink2("M3 5H6 M3 14.5H6", BLUE, 1.4)] },
    "freeze-panes": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9.5H19.5 M4.5 14.5H19.5 M9.5 4.5V19.5 M14.5 4.5V19.5", 1.4), ink2("M4.5 4.5H9.5V9.5H4.5Z", GREEN, 1.6)] },
    "layout-print-area": { layers: [ink("M5 3H16L19 6V21H5Z", 1.6), ink2("M7.5 8H9 M7.5 11H9 M7.5 14H9 M7.5 17H9", BLUE, 1.4), ink2("M12 8H16 M12 11H16 M12 14H16", MUTED, 1.2), ink2("M16 18.5H20 M18 16.5L20 18.5L18 20.5", INK, 1.3)] },
    "layout-print-order": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 12H19.5 M12 4.5V19.5", 1.4), ink2("M7 8H10 M7 15.5H10 M14.5 8H17 M14.5 15.5H17", BLUE, 1.4)] },
    "fill-color": { layers: [shape("M7 4.5L14.5 12L9.5 17H5.5L3 14.5Z", "#3a3d40", INK, 1.5), fill("M4.2 13.6L8.2 16.3L4.8 17H3.8Z", YELLOW), ink2("M18 13C19 14.6 20 16 20 17A2 2 0 0 1 16 17C16 16 17 14.6 18 13Z", BLUE, 1.2)] },
    "calc-now": { layers: [ink("M5 3.5H16L19 6.5V20.5H5Z", 1.5), fill("M7 7H17V10H7Z", NAVY), ink2("M7.5 13H9 M11 13H12.5 M14.5 13H16 M7.5 16H9 M11 16H12.5 M14.5 16H16", BLUE, 1.3)] },
    "calc-sheet": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z M4.5 9H19.5 M4.5 14H19.5 M9.5 4.5V19.5 M14.5 4.5V19.5", 1.4), fill("M8 8H16V11H8Z", NAVY), ink2("M8 8H16V11H8Z", BLUE_L, 1.1)] },
    "action-run": { layers: [ink("M5 5H19V19H5Z", 1.4), ink2(circle(12, 12, 3), GREEN_L, 1.3), fill(circle(12, 12, 2.2), "#2e5a37"), fill("M4 4H6V6H4Z M18 4H20V6H18Z M4 18H6V20H4Z M18 18H20V20H18Z", INK)] },
    // Sheet function-category tiles.
    "fn-recent": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M12 6.5L13.6 10L17.5 10.4L14.6 13L15.4 16.8L12 14.9L8.6 16.8L9.4 13L6.5 10.4L10.4 10Z", ORANGE, 1.3)] },
    "fn-financial": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M15 7.5C11.5 7.5 11.5 12.5 15 12.5 M10 10H15 M10 13.5H15", ORANGE, 1.4)] },
    "fn-logical": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M9.5 9A2.5 2.5 0 1 1 11.5 11.5C11.5 13 10 13.8 10 15.5 M10 17.8H10.1", MUTED, 1.5)] },
    "fn-text": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M8 16L12 7L16 16 M9.4 13H14.6", BLUE_L, 1.5)] },
    "fn-datetime": { layers: [ink("M5.5 5.5H18.5V19H5.5Z M5.5 9H18.5", 1.4), ink2(circle(15, 14.5, 2.8), RED, 1.4), ink2("M15 12.8V14.5L16.2 15.3", RED, 1.2)] },
    "fn-lookup": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2(circle(11, 11, 3.2), BLUE, 1.5), ink2("M13.5 13.5L16.5 16.5", BLUE_L, 1.6)] },
    "fn-math": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M8 11H16 M10.8 8C10.8 13 10.8 16 9 17 M13.2 8V17", GREEN, 1.4)] },
    "fn-stat": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.5), ink2("M7 16L9.5 12L12 14.5L15 9L17.5 11.5", RED, 1.5)] },
    "fn-compat": { layers: [ink2("M12 5.5L19 18H5Z", RED, 1.5), ink2("M12 10V14 M12 16H12.1", INK, 1.4)] },
    "fn-engineering": { layers: [ink(circle(12, 12, 5), 1.4), ink2("M12 5.5L14.5 12L12 18.5L9.5 12Z", GREEN, 1.3), fill(circle(12, 12, 1.2), GREEN_L)] },
    "fn-info": { layers: [ink2(circle(12, 12, 6.2), BLUE, 1.5), ink2("M12 10.5V16 M12 8H12.1", BLUE_L, 1.6)] },
    // SHEET reference-parity home/insert/data/review/layout pictograms (clean-room 24x24 redraws).
    "sheet-font-grow": { layers: [ink2("M3 19L8 6.5L13 19 M4.8 15H11.2", MUTED, 1.6), fill("M19 4.5L16.2 8.5H21.8Z", MUTED)] },
    "sheet-font-shrink": { layers: [ink2("M3 19L8 6.5L13 19 M4.8 15H11.2", MUTED, 1.6), fill("M16.2 4.5H21.8L19 8.5Z", MUTED)] },
    "sheet-clear-format": { layers: [ink2("M6.5 5.5H17.5 M6.5 5.5V7 M17.5 5.5V7 M12 5.5V18.5 M9 18.5H15", MUTED, 1.6)] },
    "sheet-strike": { layers: [ink("M6.5 6H17.5 M12 6V19 M9 19H15", 1.6), ink("M3.5 11.5H20.5", 1.7)] },
    "sheet-sub": { layers: [ink("M3.5 5L11.5 16 M11.5 5L3.5 16", 1.6), ink2("M16.5 14.5V19 M15.2 15.7L16.5 14.5", RED, 1.5)] },
    "sheet-sup": { layers: [ink("M3.5 8L11.5 19 M11.5 8L3.5 19", 1.6), ink2("M16.5 4V8.5 M15.2 5.2L16.5 4", RED, 1.5)] },
    "sheet-hanja": {
      layers: [
        ink2("M4 5L5.5 6 M3.5 9.5L5 10.3 M4 16.8L6 14.8", MUTED, 1.4),
        ink2("M9 5H20 M11.3 3.8V8.2 M17.7 3.8V8.2 M9 8.2H20", MUTED, 1.3),
        ink2("M9.5 11.5H19.5 M10.5 15.5H19 M14.5 10.5V18.5 M9.5 20L12 16.2 M18.5 20L16.3 16.6", MUTED, 1.3),
      ],
    },
    "sheet-cell-fit": {
      layers: [
        ink("M4 9V4H9 M15 4H20V9 M20 15V20H15 M9 20H4V15", 1.5),
        ink2("M7 7L10 10 M7.2 10H10V7.2 M17 7L14 10 M16.8 7.2V10H14 M7 17L10 14 M7.2 14H10V16.8 M17 17L14 14 M16.8 16.8V14H14", BLUE, 1.3),
      ],
    },
    "sheet-indent-dec": { layers: [ink("M11 5H20 M11 9.5H20 M11 14.5H20 M5 19H20", 1.5), ink2("M9.5 12H3 M5.5 9.5L3 12L5.5 14.5", BLUE, 1.6)] },
    "sheet-indent-inc": { layers: [ink("M4 5H20 M4 9.5H13 M4 14.5H13 M4 19H20", 1.5), ink2("M12.5 12H20.5 M18 9.5L20.5 12L18 14.5", BLUE, 1.6)] },
    "sheet-orientation": { layers: [ink("M4 4.5H14 M4 8H10 M4 11.5H14 M4 15H10 M4 18.5H14", 1.5), ink2("M18.5 4.5V19.5 M16.2 6.8L18.5 4.5L20.8 6.8 M16.2 17.2L18.5 19.5L20.8 17.2", BLUE, 1.5)] },
    "sheet-row-fit": { layers: [ink("M9 5H20 M9 9.5H20 M9 14H20 M9 18.5H20", 1.5), ink2("M4.5 4.5V19.5 M2.6 6.4L4.5 4.5L6.4 6.4 M2.6 17.6L4.5 19.5L6.4 17.6", BLUE, 1.5)] },
    "sheet-col-fit": { layers: [ink("M5 5V18.5 M19 5V18.5 M3.5 21H20.5", 1.5), ink2("M7.5 11.5H16.5 M9.5 9.3L7.5 11.5L9.5 13.7 M14.5 9.3L16.5 11.5L14.5 13.7", BLUE, 1.5)] },
    "sheet-shrink-fit": { layers: [ink("M5 5H19Q20.5 5 20.5 6.5V17.5Q20.5 19 19 19H5Q3.5 19 3.5 17.5V6.5Q3.5 5 5 5Z", 1.5), ink("M7.5 9H16.5 M7.5 12H14 M7.5 15H16.5", 1.5)] },
    "sheet-text-return": { layers: [ink("M4 5H12V10H4Z M4 14H12V19H4Z", 1.4), ink2("M6.8 7.5H9.2 M6.8 16.5H9.2", MUTED, 1.1), ink2("M18.5 4V15H13 M15.5 12.5L13 15L15.5 17.5", BLUE, 1.6)] },
    "sheet-align-distribute": { layers: [ink("M4 5H19 M8 9.5H20 M5 14.5H16 M9 19H20", 1.5)] },
    "sheet-valign-top": { layers: [ink("M5 4H19 M5 7.2H14 M5 10.4H19 M5 13.6H14", 1.5)] },
    "sheet-valign-middle": { layers: [ink("M5 5.5H19 M5 9.5H14 M5 13.5H19 M5 17.5H14", 1.5)] },
    "sheet-valign-bottom": { layers: [ink("M5 10.4H19 M5 13.6H14 M5 16.8H19 M5 20H14", 1.5)] },
    "sheet-pivot": {
      layers: [
        shape("M3.5 7.5H11.5V18.5H3.5Z", PAL, INK, 1.4),
        ink("M3.5 11.2H11.5 M7.5 7.5V18.5", 1.3),
        shape("M13.5 4.5H20.5V11.5H13.5Z", PAL, INK, 1.4),
        fill("M14.1 5.1H19.9V7H14.1Z", GREEN),
        ink("M13.5 7H20.5 M17 4.5V11.5", 1.2),
        ink2("M12.5 17.5C15.5 19.7 17.5 17.2 17 14.5 M15.7 15.6L17 14.3L18.4 15.7", BLUE, 1.4),
      ],
    },
    "sheet-selection-picture": {
      layers: [
        ink2("M4 4H7 M10 4H13 M16 4H20V8 M20 12V16 M20 20H16 M13 20H10 M7 20H4V16 M4 12V8", BLUE, 1.5),
        fill("M6 17.5L9.5 11.5L12.5 15L14.5 12.5L18 17.5Z", GREEN),
        fill(circle(15.6, 7.5, 1.4), BLUE),
      ],
    },
    "sheet-clipart": {
      layers: [
        shape("M3.5 4H20.5V20H3.5Z", "#3a3d40", MUTED, 1.3),
        ink2("M5.5 5H10.5V9.5H5.5Z M13.5 5H18.5V9.5H13.5Z M5.5 12.5H10.5V18H5.5Z M13.5 12.5H18.5V18H13.5Z", MUTED, 1.1),
        fill("M6.5 9L8 6.6L9.5 9Z", GREEN),
        fill("M15.5 5.2L16.3 7.2L18.4 7.4L16.8 8.8L17.3 10.8L15.5 9.6L13.7 10.8L14.2 8.8L12.6 7.4L14.7 7.2Z", YELLOW),
        fill("M8 17.6C7.2 17 5.8 15.8 5.8 14.6C5.8 13.7 6.5 13.2 7.2 13.2C7.6 13.2 7.9 13.4 8 13.7C8.1 13.4 8.4 13.2 8.8 13.2C9.5 13.2 10.2 13.7 10.2 14.6C10.2 15.8 8.8 17 8 17.6Z", RED),
        fill(circle(16, 15.3, 1.6), BLUE),
      ],
    },
    "sheet-table-grid": { layers: [ink("M4 4.5H20V19.5H4Z M4 9H20 M4 14.2H20 M9.3 4.5V19.5 M14.7 4.5V19.5", 1.5), fill("M4.7 5.2H8.6V8.3H4.7Z", GREEN)] },
    "sheet-shape-tri": { layers: [ink2(circle(9.5, 14, 5.5), BLUE, 1.6), ink2("M15.5 4.5L21 14H10Z", GREEN, 1.6)] },
    "sheet-picture": { layers: [shape("M4 5H20V19H4Z", SKY, INK, 1.5), fill("M4.5 18.6L9.5 11L13 15L15.5 12.5L19.5 18.6Z", GREEN), fill(circle(15.8, 8.5, 1.9), YELLOW), ink("M4 5H20V19H4Z", 1.4)] },
    "sheet-chart-column": { layers: [fill("M6.5 16V11.5H9V16Z", GREEN), fill("M10.8 16V7.5H13.3V16Z", BLUE), fill("M15.1 16V4.5H17.6V16Z", BLUE_L), ink("M4 4V19.8H20.5", 1.4)] },
    "sheet-chart-bar": { layers: [fill("M6 6H14.5V8.5H6Z", BLUE), fill("M6 10H18V12.5H6Z", GREEN), fill("M6 14H11.5V16.5H6Z", BLUE_L), ink("M4 4V19.8H20.5", 1.4)] },
    "sheet-chart-stock": {
      layers: [
        ink("M6.7 4V19.5 M11.7 3V20 M16.7 5V18.5", 1.4),
        shape("M5.2 8H8.2V13.5H5.2Z", PAL, INK, 1.2),
        shape("M10.2 5.5H13.2V10H10.2Z", BLUE, BLUE_L, 1.1),
        shape("M15.2 10.5H18.2V15.5H15.2Z", GREEN, GREEN_L, 1.1),
      ],
    },
    "sheet-chart-surface": {
      layers: [
        fill("M3.5 17L8 8L12.5 11L16 7L20.5 10V18.5H3.5Z", SKY),
        fill("M3.5 18L8 13L12.5 15L16.5 11.5L20.5 13.5V18.5H3.5Z", BLUE),
        ink2("M3.5 17L8 8L12.5 11L16 7L20.5 10 M8 8V13 M12.5 11V15 M16 7V11.5 M3.5 18L8 13L12.5 15L16.5 11.5L20.5 13.5", PAL, 1.2),
        ink("M3.5 17L8 8L12.5 11L16 7L20.5 10V18.5H3.5Z", 1.3),
      ],
    },
    "sheet-chart-radar": {
      layers: [
        ink2("M12 4L20 9.5L17 19.5H7L4 9.5Z", BLUE, 1.3),
        ink2("M12 4V12 M20 9.5L12 12 M17 19.5L12 12 M7 19.5L12 12 M4 9.5L12 12", BLUE_L, 1.1),
        fill("M12 7.5L16.5 10.7L14.8 16H9.2L7.5 10.7Z", GREEN),
        ink2("M12 7.5L16.5 10.7L14.8 16H9.2L7.5 10.7Z", GREEN_L, 1.2),
      ],
    },
    "sheet-chart-line": {
      layers: [
        ink("M4 4V19.5H20.5", 1.4),
        ink2("M6.5 15L10.5 9.5L14 12.5L18.5 6.5", BLUE, 1.6),
        ink2("M6.5 17L10.5 13L14 15.5L18.5 11", GREEN, 1.5),
        fill(circle(10.5, 9.5, 1.1), BLUE_L),
        fill(circle(14, 12.5, 1.1), BLUE_L),
        fill(circle(18.5, 6.5, 1.1), BLUE_L),
        fill(circle(10.5, 13, 1.1), GREEN_L),
        fill(circle(18.5, 11, 1.1), GREEN_L),
      ],
    },
    "sheet-chart-area": {
      layers: [
        ink("M4 4V19.5H20.5", 1.4),
        fill("M5 17.5L9 10L13 13L19 7.5V17.5Z", "#25406a"),
        fill("M5 17.5L8 14L11.5 15.5L19 11.5V17.5Z", "#1e3a24"),
        ink2("M5 17.5L9 10L13 13L19 7.5", BLUE_L, 1.5),
        ink2("M5 17.5L8 14L11.5 15.5L19 11.5", GREEN_L, 1.5),
      ],
    },
    "sheet-chart-pie": {
      layers: [
        fill(circle(12, 12, 8), "#25406a"),
        fill("M12 12V4A8 8 0 0 1 20 12Z", BLUE),
        ink2("M12 4V20 M12 12H20", PAL, 1.2),
        ink2(circle(12, 12, 8), BLUE_L, 1.5),
      ],
    },
    "sheet-chart-scatter": {
      layers: [
        ink2("M4 4V19.5H20.5", MUTED, 1.4),
        fill(circle(7.5, 15, 1.6), BLUE),
        fill(circle(10.5, 10.5, 1.6), GREEN),
        fill(circle(13.5, 13, 1.5), BLUE_L),
        fill(circle(16, 7, 1.5), GREEN_L),
        fill(circle(17.5, 12, 1.5), BLUE),
      ],
    },
    "sheet-connection-existing": {
      layers: [
        shape("M4 4.5H14V13.5H4Z", PAL, BLUE, 1.4),
        ink2("M4 7.5H14 M4 10.5H14 M8.5 4.5V13.5", BLUE, 1.2),
        shape("M10.5 12.5V18.5C10.5 19.6 12.5 20.5 15 20.5C17.5 20.5 19.5 19.6 19.5 18.5V12.5Z", "#3a2d08", ORANGE, 1.4),
        ink2("M10.5 12.5C10.5 13.6 12.5 14.5 15 14.5C17.5 14.5 19.5 13.6 19.5 12.5C19.5 11.4 17.5 10.5 15 10.5C12.5 10.5 10.5 11.4 10.5 12.5Z", ORANGE, 1.3),
        ink2("M10.5 15.5C10.5 16.6 12.5 17.5 15 17.5C17.5 17.5 19.5 16.6 19.5 15.5", ORANGE, 1.2),
      ],
    },
    "sheet-refresh-all": {
      layers: [
        shape("M5 8.5H13.5V19H5Z", PAL, INK, 1.4),
        ink("M5 11.8H13.5 M9.2 8.5V19", MUTED, 1.2),
        ink2("M20.4 7.4A4.4 4.4 0 1 0 18 10.8 M20.4 3.4V7.4H16.4", BLUE, 1.5),
      ],
    },
    "sheet-connection-new": {
      layers: [
        ink("M10 14.5A4 4 0 0 0 15.6 14.5L18.5 11.6A4 4 0 0 0 12.9 6L11.8 7.1", 1.5),
        ink("M14 9.5A4 4 0 0 0 8.4 9.5L5.5 12.4A4 4 0 0 0 11.1 18L12.2 16.9", 1.5),
        fill(circle(12, 12, 1.4), BLUE),
      ],
    },
    "sheet-connection-props": { layers: [shape("M4.5 4.5H19.5V19.5H4.5Z", "#3a3d40", MUTED, 1.4), ink2("M7.5 8H16.5 M7.5 12H13.5 M7.5 16H16.5", MUTED, 1.3)] },
    "sheet-note-new": { layers: [fill("M12 6.5C12 3.46243 9.53757 1 6.5 1C3.46243 1 1 3.46243 1 6.5C1 9.53757 3.46243 12 6.5 12C9.53757 12 12 9.53757 12 6.5Z", GREEN), fill("M7.00065 7.00001L7.00111 9.50352C7.00111 9.77966 6.77725 10.0035 6.50111 10.0035C6.22497 10.0035 6.00111 9.77966 6.00111 9.50352L6.00065 7.00001H3.49609C3.21995 7.00001 2.99609 6.77615 2.99609 6.50001C2.99609 6.22387 3.21995 6.00001 3.49609 6.00001H6.00046L6 3.49927C6 3.22313 6.22386 2.99927 6.5 2.99927C6.77614 2.99927 7 3.22313 7 3.49927L7.00046 6.00001H9.50301C9.77915 6.00001 10.003 6.22387 10.003 6.50001C10.003 6.77615 9.77915 7.00001 9.50301 7.00001H7.00065Z", PAL), fill("M17.75 4.5H12.6865C12.5142 3.96653 12.2747 3.46321 11.9782 3H17.75C19.5449 3 21 4.45507 21 6.25V13.1287C21 13.7254 20.7629 14.2977 20.341 14.7197L14.7197 20.341C14.2977 20.7629 13.7254 21 13.1287 21H6.25C4.45507 21 3 19.5449 3 17.75V11.9782C3.46321 12.2747 3.96653 12.5142 4.5 12.6865V17.75C4.5 18.7165 5.2835 19.5 6.25 19.5H13V16.25C13 14.517 14.3565 13.1008 16.0656 13.0051L16.25 13H19.5V6.25C19.5 5.2835 18.7165 4.5 17.75 4.5Z M18.439 14.5H16.25C15.3318 14.5 14.5788 15.2071 14.5058 16.1065L14.5 16.25V18.439L18.439 14.5Z", ORANGE)] },
    "sheet-note-delete": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M8.4 8.6L12.8 13 M12.8 8.6L8.4 13", RED, 1.7)] },
    "sheet-note-prev": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M13.2 11.4H7.4 M9.8 8.8L7.2 11.4L9.8 14", BLUE, 1.6)] },
    "sheet-note-next": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M6.8 11.4H12.6 M10 8.8L12.6 11.4L10 14", BLUE, 1.6)] },
    "sheet-note-show": { layers: [fill(NOTE_GLYPH, ORANGE), ink2("M5.9 11.2C7.2 9 9.2 7.9 10.8 7.9C12.4 7.9 14.4 9 15.7 11.2C14.4 13.4 12.4 14.5 10.8 14.5C9.2 14.5 7.2 13.4 5.9 11.2Z", BLUE, 1.5), fill(circle(10.8, 11.2, 1.5), BLUE)] },
    "sheet-note-all": { layers: [{ ...fill(NOTE_GLYPH, ORANGE), transform: "translate(6.9 1.2) scale(0.65)", opacity: 0.45 }, { ...fill(NOTE_GLYPH, ORANGE), transform: "translate(3.6 4.5) scale(0.65)", opacity: 0.7 }, { ...fill(NOTE_GLYPH, ORANGE), transform: "translate(0.3 7.8) scale(0.65)" }] },
    "sheet-protect": { layers: [fill("M3 6.25C3 4.45507 4.45507 3 6.25 3H17.75C19.5449 3 21 4.45507 21 6.25V11.5505C20.5901 11.1323 20.0762 10.8164 19.5 10.6449V10H15.5L15.5 12.1962C15.1826 12.723 15 13.3402 15 14V14.05C14.1943 14.2135 13.5294 14.7645 13.208 15.5H10V19.5H13V21H6.25C4.45507 21 3 19.5449 3 17.75V6.25ZM6.25 4.5C5.2835 4.5 4.5 5.2835 4.5 6.25V8.5H8.5V4.5H6.25ZM4.5 10V14H8.5L8.5 10H4.5ZM10 10L10 14H14L14 10H10ZM15.5 8.5H19.5V6.25C19.5 5.2835 18.7165 4.5 17.75 4.5H15.5V8.5ZM14 4.5H10V8.5H14V4.5ZM4.5 15.5V17.75C4.5 18.7165 5.2835 19.5 6.25 19.5H8.5V15.5H4.5Z", INK), fill("M16 15H15.5C14.6716 15 14 15.6716 14 16.5V21.5C14 22.3284 14.6716 23 15.5 23H21.5C22.3284 23 23 22.3284 23 21.5V16.5C23 15.6716 22.3284 15 21.5 15H21V14C21 12.6193 19.8807 11.5 18.5 11.5C17.1193 11.5 16 12.6193 16 14V15ZM17.5 14C17.5 13.4477 17.9477 13 18.5 13C19.0523 13 19.5 13.4477 19.5 14V15H17.5V14ZM19.5 19C19.5 19.5523 19.0523 20 18.5 20C17.9477 20 17.5 19.5523 17.5 19C17.5 18.4477 17.9477 18 18.5 18C19.0523 18 19.5 18.4477 19.5 19Z", BLUE)] },
    "sheet-workbook-protect": { layers: [fill("M4 4.25C4 3.00736 5.00736 2 6.25 2H10.6312C11.2279 2 11.8002 2.23705 12.2221 2.65901L16.841 7.27786C17.2629 7.69981 17.5 8.27211 17.5 8.86885V17.25C17.5 18.4926 16.4926 19.5 15.25 19.5H6.25C5.00736 19.5 4 18.4926 4 17.25V4.25ZM6.25 3.5C5.83579 3.5 5.5 3.83579 5.5 4.25V17.25C5.5 17.6642 5.83579 18 6.25 18H15.25C15.6642 18 16 17.6642 16 17.25V8.99753H12.7539C11.5113 8.99753 10.5039 7.99017 10.5039 6.74753V3.5H6.25ZM12.0039 4.56209V6.74753C12.0039 7.16174 12.3397 7.49753 12.7539 7.49753H14.9393L12.0039 4.56209Z", INK), fill("M6.62891 20.5C6.93778 21.3739 7.77121 22 8.75088 22H15.2509C17.8742 22 20.0009 19.8734 20.0009 17.25V11.3689C20.0009 10.7721 19.7638 10.1998 19.3419 9.77788L18.5009 8.93689V17.25C18.5009 19.0449 17.0458 20.5 15.2509 20.5H6.62891Z", INK), { ...fill(LOCK_GLYPH, BLUE), transform: "translate(9.8 9.8) scale(0.55)" }] },
    "sheet-range-allow": { layers: [fill("M3 6.24971C3 4.45495 4.45495 3 6.24971 3H17.7487C19.5435 3 20.9984 4.45495 20.9984 6.24971V11.0115C20.492 10.9678 19.9774 11.0412 19.4985 11.2317V9.99938H15.4989L15.4989 13.999H16.3539L13.999 16.3539V15.4989H9.99938V19.4985H11.5402C11.5333 19.5241 11.5266 19.5497 11.5202 19.5754L11.1644 20.9984H6.24971C4.45495 20.9984 3 19.5435 3 17.7487V6.24971ZM6.24971 4.49987C5.2833 4.49987 4.49987 5.2833 4.49987 6.24971V8.49952H8.49952V4.49987H6.24971ZM4.49987 9.99938V13.999H8.49951L8.49952 9.99938H4.49987ZM9.99938 9.99938L9.99938 13.999H13.999L13.999 9.99938H9.99938ZM15.4989 8.49952H19.4985V6.24971C19.4985 5.2833 18.7151 4.49987 17.7487 4.49987H15.4989V8.49952ZM13.999 4.49987H9.99938V8.49952H13.999V4.49987ZM4.49987 15.4989V17.7487C4.49987 18.7151 5.2833 19.4985 6.24971 19.4985H8.49951V15.4989H4.49987Z", INK), fill("M19.7649 12.2051C19.6737 12.2467 19.5847 12.2947 19.4985 12.3489C19.3565 12.4383 19.2221 12.5449 19.0984 12.6686L13.1965 18.5705C12.9317 18.8353 12.7261 19.1517 12.5917 19.4985C12.5514 19.6024 12.5174 19.7091 12.4902 19.8179L12.0327 21.6484C11.8336 22.4445 12.5547 23.1656 13.3508 22.9666L15.1813 22.5089C15.6534 22.3909 16.0846 22.1468 16.4287 21.8027L22.3306 15.9008C23.2231 15.0082 23.2231 13.5611 22.3306 12.6686C21.6789 12.0169 20.7316 11.8411 19.9203 12.141C19.9072 12.1459 19.8941 12.1508 19.8811 12.1559C19.842 12.1712 19.8033 12.1876 19.7649 12.2051Z", ORANGE)] },
    "sheet-fit-width-small": {
      layers: [
        shape("M7 4H17V20H7Z", PAL, INK, 1.4),
        ink2("M9.5 8H14.5 M9.5 11H14.5 M9.5 14H13", MUTED, 1.1),
        ink2("M6.5 12H3.5 M5 10.2L3.2 12L5 13.8", BLUE, 1.4),
        ink2("M17.5 12H20.5 M19 10.2L20.8 12L19 13.8", BLUE, 1.4),
      ],
    },
    "sheet-fit-height-small": {
      layers: [
        shape("M4.5 7H19.5V17H4.5Z", PAL, INK, 1.4),
        ink2("M7 10H17 M7 13H14", MUTED, 1.1),
        ink2("M12 5.5V2.8 M10.2 4.5L12 2.7L13.8 4.5", BLUE, 1.4),
        ink2("M12 18.5V21.2 M10.2 19.5L12 21.3L13.8 19.5", BLUE, 1.4),
      ],
    },
    "sheet-scale-small": {
      layers: [
        ink2("M5 4H8 M11 4H14 M17 4H19V6 M19 9V12 M19 15V18 M19 20H17 M14 20H11 M8 20H5V18 M5 15V12 M5 9V6", INK, 1.3),
        ink2("M8 16L16 8 M11 8H16V13", BLUE, 1.6),
      ],
    },
    "sheet-quick-fill": {
      layers: [
        ink("M6 4.5H18Q20 4.5 20 6.5V17.5Q20 19.5 18 19.5H6Q4 19.5 4 17.5V6.5Q4 4.5 6 4.5Z", 1.5),
        ink("M5 8H19", 1.3),
        ink2("M12 8V15.8 M8.8 12.7L12 15.9L15.2 12.7", BLUE, 1.7),
      ],
    },
    "sheet-border-dotted": {
      layers: [
        ink2("M4 4H6 M9.5 4H11.5 M15 4H17 M19 4H20 M20 4V6 M20 9V11 M20 14V16 M20 18V20 M20 20H18 M15 20H13 M10 20H8 M5 20H4 M4 20V18 M4 15V13 M4 10V8 M4 5V4", MUTED, 1.5),
        ink2("M4 20.5H20", BLUE, 1.8),
      ],
    },
    "sheet-autosum": { layers: [ink2("M18 5.5H6.5L12.5 12L6.5 18.5H18", BLUE, 2)] },
    "sheet-calc-options": {
      layers: [
        shape("M5 3.5H19V20.5H5Z", PAL, INK, 1.5),
        fill("M7 5.5H17V9H7Z", BLUE),
        fill(circle(8, 11.8, 1.1), BLUE_L),
        fill(circle(12, 11.8, 1.1), INK),
        fill(circle(16, 11.8, 1.1), INK),
        fill(circle(8, 14.8, 1.1), INK),
        fill(circle(12, 14.8, 1.1), BLUE_L),
        fill(circle(16, 14.8, 1.1), INK),
        fill(circle(8, 17.8, 1.1), INK),
        fill(circle(12, 17.8, 1.1), INK),
        fill(circle(16, 17.8, 1.1), BLUE_L),
      ],
    },
  });

  Object.assign(COLOR_ICONS, {
    // DOC ribbon and status-bar pictograms: filled/outlined 24x24 drawings with rounded joins.
    table: { layers: [shape("M4.5 4.5H19.5V19.5H4.5Z", PAL, INK, 1.6), fill("M5 4.9H19V8H5Z", NAVY), ink2("M5 8.2H19 M5 12H19 M5 15.8H19 M9.5 8.2V19.2 M14.5 8.2V19.2", BLUE, 1.3)] },
    link: { layers: [ink2("M10 14.5A3.7 3.7 0 0 0 15.2 14.5L18 11.7A3.7 3.7 0 0 0 12.8 6.5L12 7.3", BLUE, 1.8), ink2("M14 9.5A3.7 3.7 0 0 0 8.8 9.5L6 12.3A3.7 3.7 0 0 0 11.2 17.5L12 16.7", BLUE, 1.8)] },
    equation: { layers: [ink2("M5.5 7H18.5 M8 7V18.5 M16 7V18.5", BLUE, 2), fill("M5.2 5.2H18.8V7.2H5.2Z", BLUE_L), fill("M5.2 18.2H18.8V20.2H5.2Z", BLUE_L)] },
    "file-doc": { layers: [shape("M5.5 2.5H14.5L19 7V21.5H5.5Z", PAL, INK, 1.6), fill("M14.5 2.5L19 7H14.5Z", BLUE_L), ink2("M8.5 10.5H16 M8.5 13.5H16 M8.5 16.5H13", BLUE, 1.3)] },
    grid: { layers: [shape("M4.5 4.5H19.5V19.5H4.5Z", PAL, INK, 1.5), ink2("M4.5 9.5H19.5 M4.5 14.5H19.5 M9.5 4.5V19.5 M14.5 4.5V19.5", BLUE, 1.4)] },
    styles: { layers: [shape("M4.5 4H15V10.5H4.5Z", PAL, INK, 1.5), fill("M6.2 6.2H13.3V8.3H6.2Z", BLUE_L), ink2("M4.5 14H12 M4.5 18H10", INK, 1.5), shape("M16.5 15.5L19.8 12.2L22 14.4L18.7 17.7Z", ORANGE, ORANGE, 1), fill("M16.5 15.5L18.7 17.7L16.8 19.6H14.5V17.5Z", YELLOW)] },
    "align-left": { layers: [ink2("M4 5.5H20 M4 9.5H14 M4 13.5H20 M4 17.5H14", MUTED, 1.4), ink2("M4 5.5H16 M4 13.5H16", BLUE, 1.9)] },
    "align-center": { layers: [ink2("M4 5.5H20 M4 9.5H20 M4 13.5H20 M4 17.5H20", MUTED, 1.4), ink2("M6.5 5.5H17.5 M6.5 13.5H17.5", BLUE, 1.9)] },
    "align-right": { layers: [ink2("M4 5.5H20 M4 9.5H20 M4 13.5H20 M4 17.5H20", MUTED, 1.4), ink2("M8 5.5H20 M8 13.5H20", BLUE, 1.9)] },
    "align-justify": { layers: [ink2("M4 5.5H20 M4 9.5H20 M4 13.5H20 M4 17.5H20", MUTED, 1.4), ink2("M4 5.5H20 M4 13.5H20", BLUE, 1.9)] },
    "list-checks": { layers: [shape("M3.5 4.5H8.5V9.5H3.5Z", PAL, INK, 1.2), shape("M3.5 12H8.5V17H3.5Z", PAL, INK, 1.2), ink2("M11.5 7H20 M11.5 14.5H20", INK, 1.7), ink2("M5 6.8L6 7.8L7.4 5.9 M5 14.2L6 15.2L7.4 13.3", GREEN, 1.6)] },
    "switch-vertical": { layers: [shape("M4.5 4H13V11H4.5Z", PAL, INK, 1.4), shape("M11 12.5H19.5V19.5H11Z", PAL, INK, 1.4), ink2("M16 5.5V13.5 M13.8 11.3L16 13.5L18.2 11.3", BLUE, 1.6), ink2("M8 10V18.5 M5.8 16.3L8 18.5L10.2 16.3", BLUE, 1.6)] },
    "total-pages": { layers: [shape("M5 3H16L19.5 6.5V21H5Z", PAL, INK, 1.5), ink2("M16 3V6.5H19.5", INK, 1.2), ink2("M7.5 10H15 M7.5 13H15", MUTED, 1.3), fill("M7.5 16H17V19.5H7.5Z", BLUE_L), ink2("M9 17.6H15.5", PAL, 1.1)] },
    "file-name": { layers: [shape("M5 3H16L19.5 6.5V21H5Z", PAL, INK, 1.5), ink2("M16 3V6.5H19.5", INK, 1.2), ink2("M7.5 10H15 M7.5 13H13", MUTED, 1.3), fill("M7.5 16H17V19.5H7.5Z", BLUE_L), ink2("M9 17.2H15.5 M9 18.4H13.5", PAL, 1.1)] },
    "first-page": { layers: [shape("M5 3H16L19.5 6.5V21H5Z", PAL, INK, 1.5), ink2("M16 3V6.5H19.5", INK, 1.2), ink2("M9 9.5V17.5 M15 9.5V17.5", BLUE, 1.8), ink2("M7.5 13.5H16.5", BLUE_L, 1.4)] },
    "border-all": { layers: [shape("M4 4H20V20H4Z", PAL, INK, 1.6), ink2("M4 12H20 M12 4V20", BLUE, 1.4), fill("M4.7 4.7H11.3V11.3H4.7Z", BLUE_L), fill("M12.7 12.7H19.3V19.3H12.7Z", BLUE_L)] },
    "font-increase": { layers: [ink("M3.5 19L8.5 6H10.5L15.5 19 M5.3 15H13.7", 1.6), ink2("M18.5 9.5V17.5 M15.8 12.2L18.5 9.5L21.2 12.2", GREEN, 1.7)] },
    "font-decrease": { layers: [ink("M3.5 19L8.5 6H10.5L15.5 19 M5.3 15H13.7", 1.6), ink2("M18.5 9.5V16.5 M15.8 13.8L18.5 16.5L21.2 13.8", RED, 1.7)] },
    bold: { layers: [ink2("M7 4H12.8C15.2 4 16.8 5.3 16.8 7.6C16.8 9.3 15.6 10.5 13.8 10.9C16 11.3 17.4 12.7 17.4 15C17.4 17.6 15.5 19.5 12.8 19.5H7Z", BLUE, 2), ink2("M10 6.5V17", BLUE_L, 1.2)] },
    italic: { layers: [ink2("M9.5 4H17 M7 20H14.5 M14.5 4L9.5 20", BLUE, 2)] },
    underline: { layers: [ink2("M7 4V11C7 14 9 16 12 16C15 16 17 14 17 11V4", BLUE, 2), ink2("M5 20H19", BLUE_L, 1.8)] },
    strikethrough: { layers: [ink2("M7.8 8C8.2 5.4 10 4.2 12.2 4.2C14.6 4.2 16.4 5.5 16.8 7.6 M7.4 16.4C7.8 18.6 9.8 19.8 12.2 19.8C14.8 19.8 16.8 18.4 16.8 16.2C16.8 14.8 16 13.8 14.5 13", INK, 1.7), ink2("M4 12H20", RED, 1.8)] },
    ruler: { layers: [shape("M3 7.5H21V16.5H3Z", PAL, INK, 1.5), fill("M3.5 8H7.5V11H3.5Z", BLUE_L), fill("M11 8H13V11.5H11Z", BLUE_L), fill("M17 8H19V11.5H17Z", BLUE_L), ink2("M7.5 8V12 M9.5 8V10 M15 8V12 M21 8V12", BLUE, 1.2)] },
    autocomplete: { layers: [shape("M3.5 8H16.5Q19 8 19 10.5V14.5Q19 17 16.5 17H9L5.5 20V17H3.5Q2 17 2 15.5V9.5Q2 8 3.5 8Z", PAL, INK, 1.5), fill(circle(7, 12.5, 1.15), BLUE), fill(circle(10.5, 12.5, 1.15), BLUE), fill(circle(14, 12.5, 1.15), BLUE), fill("M19 2.5L20 4.8L22.3 5.8L20 6.8L19 9.1L18 6.8L15.7 5.8L18 4.8Z", YELLOW)] },
    "save": { layers: [shape("M4.5 4.5H16.5L19.5 7.5V19.5H4.5Z", BLUE, NAVY, 1.4), fill("M7.5 4.8H15V9.5H7.5Z", PAL), fill("M7 13H17V19.5H7Z", PAL), ink2("M9 15.5H15", BLUE_L, 1.2)] },
    undo: { layers: [ink2("M9 14L4.5 9.5L9 5 M4.5 9.5H14C17.5 9.5 20 12 20 15.2C20 18.4 17.5 20.5 14 20.5H10", BLUE, 1.9)] },
    redo: { layers: [ink2("M15 14L19.5 9.5L15 5 M19.5 9.5H10C6.5 9.5 4 12 4 15.2C4 18.4 6.5 20.5 10 20.5H14", BLUE, 1.9)] },
    printer: { layers: [shape("M7 8V3.5H17V8Z", PAL, INK, 1.4), shape("M4 8H20Q21.5 8 21.5 9.5V16.5Q21.5 18 20 18H17V13H7V18H4Q2.5 18 2.5 16.5V9.5Q2.5 8 4 8Z", MUTED, INK, 1.4), shape("M7 13.5H17V20.5H7Z", PAL, INK, 1.4), fill(circle(18.2, 11, 1), GREEN), ink2("M9 16H15 M9 18H13.5", BLUE_L, 1.1)] },
    search: { layers: [ink2(circle(10.3, 10.3, 6.2), BLUE, 2), ink2("M15 15L20.5 20.5", BLUE, 2.1), fill(circle(8.4, 8.4, 1.5), PAL)] },
    trash: { layers: [shape("M6.5 7H17.5L16.7 20H7.3Z", PAL, INK, 1.4), shape("M4.5 5H19.5", PAL, INK, 1.6), shape("M9 5V3.5H15V5", PAL, INK, 1.4), ink2("M10 10V17 M14 10V17", BLUE_L, 1.3)] },
    "zoom-in": { layers: [ink2(circle(10.3, 10.3, 6.2), BLUE, 2), ink2("M15 15L20.5 20.5", BLUE, 2.1), ink2("M10.3 7.2V13.4 M7.2 10.3H13.4", GREEN, 1.8)] },
    "zoom-out": { layers: [ink2(circle(10.3, 10.3, 6.2), BLUE, 2), ink2("M15 15L20.5 20.5", BLUE, 2.1), ink2("M7.2 10.3H13.4", RED, 1.8)] },
    plus: { layers: [ink2("M12 4.5V19.5 M4.5 12H19.5", BLUE, 2.1)] },
    close: { layers: [ink2("M6 6L18 18 M18 6L6 18", INK, 2)] },
    "file-plus": { layers: [shape("M5.5 2.5H14.5L19 7V21.5H5.5Z", PAL, INK, 1.6), fill("M14.5 2.5L19 7H14.5Z", BLUE_L), ink2("M12.2 10.5V17.5 M8.7 14H15.7", GREEN, 1.9)] },
    "folder-open": { layers: [shape("M3 7H8.5L10.8 9.2H20V11H6.2L3 19.5Z", ORANGE, ORANGE, 1.3), shape("M4 11.5H21L18 19.5H1.5Z", YELLOW, "#c99b1f", 1.2)] },
    "text-box": { layers: [shape("M4 4.5H20V19.5H4Z", PAL, INK, 1.5), ink2("M7 7.5H13.5 M10.3 7.5V12.5", INK, 1.5), ink2("M7 15H17 M7 17.2H14", BLUE, 1.4)] },
    currency: { layers: [shape(circle(12, 12, 8.5), PAL, BLUE, 1.6), ink2("M12 6.5V17.5", BLUE, 1.5), ink2("M15 8.8C14.4 7.6 13.4 7 12 7C10.3 7 9.2 8 9.2 9.4C9.2 10.8 10.2 11.4 12 11.8C13.8 12.2 14.9 12.8 14.9 14.2C14.9 15.6 13.7 16.5 12 16.5C10.5 16.5 9.4 15.8 8.9 14.6", BLUE, 1.5)] },
    "currency-won": { layers: [shape(circle(12, 12, 8.5), PAL, BLUE, 1.6), ink2("M7.2 8.2L9.8 15.8L12 10.6L14.2 15.8L16.8 8.2", BLUE, 1.6), ink2("M8.3 11.4H15.7 M8.3 13.8H15.7", BLUE_L, 1.2)] },
    percent: { layers: [ink2("M18.5 5.5L5.5 18.5", BLUE, 1.9), ink2(circle(7.7, 7.7, 2.4), BLUE, 1.8), ink2(circle(16.3, 16.3, 2.4), BLUE, 1.8)] },
    "decimal-comma": { layers: [ink2("M8.5 7H19 M8.5 11H19 M8.5 15H19", BLUE, 1.8), ink2("M18.5 13.5V18.5C18.5 20 17.7 20.8 16.4 21.2", INK, 1.6)] },
    "decimal-up": { layers: [fill(circle(5, 12.5, 1.8), BLUE), ink2("M9.5 6.5H20 M9.5 12H17 M9.5 17.5H20", BLUE, 1.8), ink2("M16.5 17V12.5 M14.3 14.7L16.5 12.5L18.7 14.7", GREEN, 1.7)] },
    "decimal-down": { layers: [fill(circle(5, 12.5, 1.8), BLUE), ink2("M9.5 6.5H20 M9.5 12H17 M9.5 17.5H20", BLUE, 1.8), ink2("M16.5 12.5V17 M14.3 14.8L16.5 17L18.7 14.8", RED, 1.7)] },
    "valign-top": { layers: [ink2("M8 5H20 M8 9.5H16 M8 14H20 M8 18.5H16", MUTED, 1.6), ink2("M4.5 5V19", BLUE_L, 1.4), fill("M2.7 7.2L4.5 5L6.3 7.2Z", BLUE)] },
    "valign-middle": { layers: [ink2("M8 5H20 M8 9.5H16 M8 14H20 M8 18.5H16", MUTED, 1.6), ink2("M4.5 5V19", BLUE_L, 1.4), fill("M2.7 7.2L4.5 5L6.3 7.2Z", BLUE), fill("M2.7 16.8L4.5 19L6.3 16.8Z", BLUE)] },
    "valign-bottom": { layers: [ink2("M8 5H20 M8 9.5H16 M8 14H20 M8 18.5H16", MUTED, 1.6), ink2("M4.5 5V19", BLUE_L, 1.4), fill("M2.7 16.8L4.5 19L6.3 16.8Z", BLUE)] },
    "even-odd": { layers: [shape("M4 5H10V11H4Z", BLUE_L, BLUE, 1.4), shape("M14 5H20V11H14Z", PAL, INK, 1.4), shape("M4 13H10V19H4Z", PAL, INK, 1.4), shape("M14 13H20V19H14Z", BLUE_L, BLUE, 1.4)] },
    "columns-3": { layers: [shape("M4 5H9.2V19H4Z", PAL, BLUE, 1.5), shape("M9.4 5H14.6V19H9.4Z", BLUE_L, BLUE, 1.4), shape("M14.8 5H20V19H14.8Z", PAL, BLUE, 1.5)] },
    autosum: { layers: [ink2("M18.5 5.5H6L12.2 12L6 18.5H18.5", BLUE, 2.1)] },
  });
  Object.freeze(COLOR_ICONS);

  const ICONS = Object.freeze({ ...STROKE_ICONS, ...COLOR_ICONS });

  function createIcon(document, name) {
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
      for (const layer of colorSpec.layers) {
        const path = make("path");
        path.setAttribute("d", layer.d);
        if (layer.fill) path.setAttribute("fill", layer.fill);
        if (layer.stroke) path.setAttribute("stroke", layer.stroke);
        if (layer.width != null) path.setAttribute("stroke-width", String(layer.width));
        if (layer.cap) path.setAttribute("stroke-linecap", layer.cap);
        if (layer.join) path.setAttribute("stroke-linejoin", layer.join);
        if (layer.dash) path.setAttribute("stroke-dasharray", layer.dash);
        if (layer.opacity != null) path.setAttribute("opacity", String(layer.opacity));
        if (layer.transform) path.setAttribute("transform", layer.transform);
        svg.appendChild(path);
      }
      return svg;
    }
    const paths = STROKE_ICONS[name];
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
