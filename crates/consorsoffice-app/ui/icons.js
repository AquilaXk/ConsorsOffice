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
    "chevron-down-thin": ["M5.5 9L12 15.5L18.5 9"],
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
    "cell-format": { layers: [ink("M4.5 4.5H19.5V19.5H4.5Z", 1.6), ink2("M7.5 8H10V10.5H7.5Z M7.5 13.5H10V16H7.5Z M12.5 9.2H16.5 M12.5 14.8H16.5", BLUE, 1.4)] },
    "clear-contents": { layers: [ink2("M7.5 13.5L12 9L18 15L14 19H10Z", ORANGE, 1.5), fill("M9.7 15.5L11.8 13.4L14.2 15.8L12 18H10.8Z", RED), ink2("M6 7.5L10.5 12", MUTED, 1.2), fill(circle(5.8, 6.2, 1.3), MUTED), fill(circle(9.4, 10.2, 1.3), MUTED)] },
    "cell-wrap": { layers: [ink("M4.5 6H14 M4.5 10H14 M4.5 14H11 M4.5 18H9", 1.5), ink2("M17.5 5V17 M14.5 14L17.5 17L20.5 14", BLUE, 1.6)] },
    "sort-asc": { layers: [ink2("M3 12L6 4L9 12 M4.2 9.5H7.8", BLUE, 1.5), ink("M10.5 4.5H15.5L10.5 11.5H15.5", 1.5), ink2("M19 4V19 M16.5 16.5L19 19L21.5 16.5", INK, 1.5)] },
    "sort-desc": { layers: [ink("M3 4.5H8L3 11.5H8", 1.5), ink2("M10.5 12L13.5 4L16.5 12 M11.7 9.5H15.3", BLUE, 1.5), ink2("M19 4V19 M16.5 16.5L19 19L21.5 16.5", INK, 1.5)] },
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
    // SHEET no-source counterpart: kept as reference ribbon drawing.
    "sheet-hanja": {
      layers: [
        ink2("M4 5L5.5 6 M3.5 9.5L5 10.3 M4 16.8L6 14.8", MUTED, 1.4),
        ink2("M9 5H20 M11.3 3.8V8.2 M17.7 3.8V8.2 M9 8.2H20", MUTED, 1.3),
        ink2("M9.5 11.5H19.5 M10.5 15.5H19 M14.5 10.5V18.5 M9.5 20L12 16.2 M18.5 20L16.3 16.6", MUTED, 1.3),
      ],
    },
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

  // Raw DEFLATE decoder for the embedded DOC/SHEET source-path payloads (stored, fixed and dynamic blocks).
  function inflateRaw(bytes) {
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const bits = (n) => {
      while (bitCnt < n) { bitBuf |= bytes[pos++] << bitCnt; bitCnt += 8; }
      const v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n; bitCnt -= n;
      return v;
    };
    const huff = (lens) => {
      let max = 0; for (const l of lens) if (l > max) max = l;
      const bl = new Array(max + 1).fill(0), next = new Array(max + 1).fill(0), map = new Map();
      for (const l of lens) if (l) bl[l]++;
      let code = 0;
      for (let b = 1; b <= max; b++) { code = (code + bl[b - 1]) << 1; next[b] = code; }
      for (let i = 0; i < lens.length; i++) if (lens[i]) map.set((lens[i] << 16) | next[lens[i]]++, i);
      return { max, map };
    };
    const decode = (h) => {
      let code = 0;
      for (let len = 1; len <= h.max; len++) {
        code = (code << 1) | bits(1);
        const sym = h.map.get((len << 16) | code);
        if (sym !== undefined) return sym;
      }
      throw new Error("bad huffman code");
    };
    const LB = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258], LE = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DB = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577], DE = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    const out = []; let last = 0;
    while (!last) {
      last = bits(1); const type = bits(2);
      if (type === 0) {
        bitBuf = 0; bitCnt = 0;
        const len = bytes[pos] | (bytes[pos + 1] << 8); pos += 4;
        for (let i = 0; i < len; i++) out.push(bytes[pos++]);
        continue;
      }
      let lit, dist;
      if (type === 1) {
        const ll = new Array(288);
        for (let i = 0; i < 288; i++) ll[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
        lit = huff(ll); dist = huff(new Array(32).fill(5));
      } else if (type === 2) {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
        const cl = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) cl[order[i]] = bits(3);
        const clh = huff(cl), lens = [];
        while (lens.length < hlit + hdist) {
          const sym = decode(clh);
          if (sym < 16) lens.push(sym);
          else {
            const rep = sym === 16 ? bits(2) + 3 : sym === 17 ? bits(3) + 3 : bits(7) + 11;
            const val = sym === 16 ? lens[lens.length - 1] : 0;
            for (let i = 0; i < rep; i++) lens.push(val);
          }
        }
        lit = huff(lens.slice(0, hlit)); dist = huff(lens.slice(hlit, hlit + hdist));
      } else throw new Error("bad block type");
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const len = LB[sym - 257] + bits(LE[sym - 257]);
          const di = decode(dist);
          const d = DB[di] + bits(DE[di]);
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
    "7X1bryTHceZfacxz8SDvFz+6LfgYLvnBWJ8HE3qgOEfSQEOOPBzuGl7sf9/4vojIqq4ZSpRlw34wgWF3dGVlRkZGxj3z/N83f3jzV1+/+WW+tadU7/lWnkqtoa9PfXDLz7E/9XqP86mWMuXnFFcb+YpGLzE9hRTHPYWnmtu4xfjUU5Wm4SnkXAGXUeV36QRAjlleCs+xPsmnwvdYnmZrp8YySstpdRbLzcbZ8VXeDnsM8vOzD3+0XG96T94zRrphWHn7Beg8r+Gt8Qlnn4POSQeROT+TYica5NtBHVLrBS3++c325pekYXmq9/qURuZX/juBpOAQTOTfi/zwvF7GU6BZ8GgfhJ7lRz7EJG54DWNzQK6R9xzHU49NRyBO+KYEH95D0d8CR4/lxbvmO1waLj1B6857n4Y4vxFzEtV7SCREvSejX2/Hpz6SzzvXKRX+lFYD+cp38WkN1qc+ks/7qXXKt3NP3afHlu2pzzR3wW7IMmJasbRyl89WB1+cFd3Wp1xiP8Nod7T/6Xbaz9Ee4+w2LrHZ18N56WxeOpuXziY7u/ugYM0yxhr0BOvkpg3edcVS6HG3QY/O5qWzeelsPnR2/yPtFPmjPcbZbVyb+Vxkf+zs8xk8duZkn5dl+pxi52Xaz2tOJqAUK7NHk3Bl1vW5npmQK6OrmMt4JqjNOcpq7bC9A7EVYqyYUpmCiTxunWSZvReIj1AUwzIHxUnKsb/I4znzwE6U38mY+LzFjAfPgnuuWX4meDPwxVo929sv1iuEVy0hQXjVnFUOpRIxWk2tqVyaXeFAbGqvQqf4FFspPqlnJ9J1sibZSBAj0Yu1dfFGAsp70r6rlMsOrs/Lz07CAbimZ/t8sefP5xH8nTVzpZO+End71R8/W3O+ar/5s91hJzU/nNLegX26iOXaOJ5GdafA3dfWpkcZWRcxnGAO+5L7tHUIHd2b+CzXiHz8cp7V6t16c85dvxsWjpTh6CvlnGMEXJx1HkLa9CbaTFReCpXzbD13wqVxl9ZRFJ6lHzyeZHeOSRFTG+GSB3FISfSkwNSSAgdwl8CtjYYliLNRZNUeIPmfZo6ciigbKAdRxY24y8w4bp1xjYv2tUaKuBaoJp6kGeEeJsctU7l/xC5LLqo8J6jup1ZGwe4RUolqknalEO9aZV5J8Gq1gWFyDQPPxY5olOcjZsDy81RlkgvgPAN3bRiF/YlUGoBLGhxvhNR3tMuBUm6GIGZTFvrkCFhAKDSD81NtMd5We6XXHXj3wfUJsU3s1p5jwy4fJZJOMwXSLRYu3ww9KVhJ/jELyRIxLcAjGly5fKNo864SbISsvY1OmXLmjqu+X6r4UZ1DZ5/VeLoq9fvZBHhU57AVTubD2ag46/sh1AOVxs6vIJw0C7DtDrj3qTuzd5iy8numgVT5XOG7wElsm9Pj6+vn7nfCHPkZmM8WMdUk8zJh06IO2dIZlnEOQBZ83uwt6reiD561cwyiv06xm7q2zOl4k4LCyGXAXceMx8NxvDe8NyVWwCyfdUJ3nScRURKsYQ6w3o/vnNh6aRhdSA5dE12fdlNzX6b0UjF7iMYYaSaJfTDodERYm/lZZB5oWWn7JKhh2UXSvIls6zftyhS8iEA0zKuT1SkUD+cVRc61Z4x56oFWg/ctPbzM58wuKzEYL/JeFtcG6CoqfQ2xPrsijDGS6Kbn/jKeM2eXFx7+mYlONtubhgqml8hSKg1SIFZF9hXhCSkgOItU2mNTNGUU4NVIH+0s3YbgC1TTi6qucuuCS7E5d0gDmDKhz0pPYIqcBhwa1XOuIvD2wgXqrpgUQeGdCGnA0ROtK3GPxgF1um6J20SMCmVxvmK8qPtL/AzQUAw+umR4NuGW+FsKsDv/quP4Gw1f8Tu0ok280Z+8y6eOqFtJPb2swyjUdVNTtiuS/kpSi1Gl/jMYu2PAPvVRIy72kgLszb9ymPVGvHHOEXZcdV0qnVAGYzj6QQndyot9LqjTkJSvSg2V4XiB/aGPru6VrKaOhQcZSPgbBNiTfdMRvH1TZ5Pu4nIgO2xMsUxpD6QQixhJOYZKWqcy8h2qXkxG2Ed5NNhJtfbR5FPsbbG8J5ol2GdRlEq9D2s3iH6D7STtMmBBEh4r2vE96Oi9GQwLNURYkFO8baXyEGW1YNE2osxuqz10+si79ycs2IGvjwddimk7PoDBRo6vtB8xtLvPB5spV+Cl8xU4NNHxix4gauy70kltEvWnO4xI2aNjVm9FTRdLXr0ALimtUYBtjQcWwI7tDEv0y3Y2C8ibGJrPEhpHYaMC4KQqvAyony6ypJFKuckqAJ50s0Vnl6rw1IBKjlkVZEhqUUAhOxylXbTmXJQpFtVdu7NFmvRyJxZX4JaAtqATBhdVVYyhb4t+9+k5U/j0nWmcPM5UTj5nOievM+UivzLt/sDaRxwm34/gVr4EuizWcYRyLjEuxH0eI2EJ9sLtBB2hn/spRnYJDYlmeYjvWCxpRVYugSGN0Oi454jOOdLjsRgZmiLi5WGAoQEiEZt4NA6hBBH8ckxphXjW51yhIwZ5iOl5zHNcaIWZXlTWu5BBexiPInvFxO+7tGtBHFNBdU9RZR9NiabyVeiMD5Vo8rVSMuLT5KW1pHEmb9fVY919rKKfdzBBlndFHY1eqNwMrjHVdvP2WXGTVdB2CXtHXPli7Q6Y7bz9ngyu9n60dtXeO2DvV9s3HXf3/obh6+MNw9PxcdjxHZf59cv8+mV+Rns11E1tCVGNogBu3OkDqowyABys3oaQejUUe5lv52fSfq0aPaGj+erh1Km35FjRdHJ9Rn8ntKZyTslqlfY4GaYS7Du4XySD2pYRIuKAMfvbah85a7B0QDuBQRX6imh3gru08/ZgRsLwVfG++FyB7Yb2f4Kr9avtB/HbvT9R/IqvjUerrtHJIj4LNnxXe5sPDIfz/GCnnOcHKwb4Gp1gZCfuEV8lLuFQu4TfOhdzqgWzmmEDL6rbVg1iFqrgk5kKe8XeGJuIQ9xSYaciRqMINm5KaIcC+z5RMnF54XFLcx/hVlS2SHuzaaxdtfAkRBhNrjhrglc+TGiHPGF4xjKjBu3FVwPcoMJgfmnwYcagKkwovfenPIIStl7wigydT4snDH6dGjBnzMDaKPsGQy2FZ5unUEIoQvcUU5FR1SlOExOQMZtqjZYLZIh4rqRqmj1zD4uLp2xU4AEIMasuf4sTgbicmu7CGRNkWIyBMgV+yh0RgUgZE2olScVzn5BFPYt+uV0W7azrGieE7AREli5Kp5V4p4/Eh97oQd9Q6LLnVk4ZiwOuS9Hpe96H9tnNLr2fRr0d2FBVVVW2BUFRijr9zOz6rCNNacLkIEtDja7pRJtPPCbk7S55D+eHWUI5a1CdkwH9nEdxhLHStPHNVu8w1MkqZhtoM0+FqcKKa0aMlgziPU75NPVduf/CfeEeFLVwmkKgTs1Oa/mmW81fKUrsWBa1I8O21o7fYN0Es26s79U42PvhZBiEwyaw5k4Eaa5UEKydDPgtrpb6deGc4kJltS/eB+P72q+tgbd1wDH3fJWudjmmv8hhzfFt5yvMuj2S8nYitPYUToRY/BWUBXUCJ0KW25nEaxFvy3LsF9raRoj9WOHujPnIpC/KoGZRkUk/403Tjw+crHSap9ccSI+2Xb+so3NzPNiZ0Z7VctmzOqBuBHKyf6pAV8u4ap5QWd4zome+fzm4nmGNMahXah0ip7I4WGowj1zouHYVdTlFmEuhFYrOVPKYO8IjiNqgH00FiKdTm3h+Ymz17r/foHDld3OExwnu4pTMu8MWf/DXO1yWCceR3Tr8rMPGXdGBVSY2VoSYVXRFxzQ4kjodjFYQm/XZwo8sBWK1Dbg88DN7Ypg+IE4PP1SpMLN4pPRTMdtMKgEtwO2O0PiIoNJsMcybwjSjZRgwn7ZvRC/u3l8xdH08MYoLbUag0wDGNNLtsjgugmcNyRcAorh1bjBdICxtmGv94DvKGGt9aYxA8tkQ0MKhLQxgGPUZHcFd2FE0a/QJMMzY2zHBAzYCWHsj0O79TcfWhnMCOzq+AI6uL5DNxtfPJ+vL68Sw5YedKliOxSaRRkNk3DLXudiJsf0QndscdGY8YGVWf92Z2bpdTG/D7pe1Uf2vre/NehkrFhQ9nkWfMnGyuvcrI8LWXL/S5YT9qQh7y6biRGN/8AoZDLP+8bCtdwwR2/V0PJaQiBQSiZBqqf7gg6dGLjSJElwG4pvLQJdDgU7FeumQXNl0sQ+zJJhLrqiS6yh6yKveIVP8HlI4LSmcPpfCaUlhe82BfvWwC9svWe14zEebi9LvaH9SE/nwmMRQrNSAIwXa/xVyAMFXEVQ3pNpiadS2MDWpeMVGiJZogJbqFtgaMQGuMjijt0UEGvxq8TM6g65igT6LvxFj7FCuhdkjbQcV2xJCSdaPwCJGOTBz3oytsbqmIozHX5tlLIqGmPpY04jqNFOxz6rJoYwct39FpPquX1PRUqPZ2JvYzQqGxtjtLB1ewexp0nMNUZRER2mA+uI5DwRPS88i9eE1I5cmhLtD0kSk6xCIQPgLjRtlaoijRXYm3e7ieUzLy2GwO4NpIS1kDiwP1I/5wKEMdc30sqBcZOETJAfI2DUJj4ikyqKBZhcnAwI0hA4HKiSRjftja4viE5lQ866hQ41Z1zYQU6txNF2vwoBnsfXOTAcZLP6RJnUNFsclFC2yajlA8Inz1rqFLkHH3GemAKwF8kacRyyk0DIXBn6EjSgjRi0OUhCFUI7HQ0h/YyFHoQnRUoISzChn4MaTQW6Igo5CkyQOTdTHZk68xQ9Lb0kT2NQBaXRNUAnhGOxNtdMeLTFDZ4gvVzp0UGMuPcAHZT4M6zrFh0PyjDBU/BAFVA5QCWWgqBlmVwWk3oLI7JrEFtcNbhBSnAwUiL6Ce91aV/WJgAAkepudKYxY6TQTRq6jttKO5w1cR/c89M60kfAZ+xNTr999XURziKfIdetCFegEvKChacbeRup1MoMpmuUFwQGYVQZDoORE21de1EhCjVVzlmFM8m+YjNVS/5K9s2WDIIUoD0XEyA7DFkDuULdFPreNKChYfWUYW/MYKx9oaDRKMHwxDveM0IQYRJhH9CkymvLBRRHWiP471wz+dPIIlcMIXYn6PsGi9vJtvZ9VT1u/DjMXxywtPhPfmzMxERAaNJjAtVBKtszQpghllXMJ/jtKD9JskK5VqzQgnO9IvVtlxCwMeAvLqTbWygY0T4wiTZEzOz97tt+zGTMwdqSfOa2frnBSKz1oYk0+UZhQsuGEZD6CHZrEqJVzjVPLFmBwEeXBiJdQP+8X0h85eQ0yyrRZbDM0tYm8AayXFDVGLvuMEeHcNP8v1GOhQzVZIzYvV6uWrMkaRF/YfvK5CNdEY6xUUzEoOBCB0BlCEj7h7MUkbQpXy3Ic2FkuVWSOxvFGxYLimVm1oWuZaK3N+tIa09opogpJyaFZuyJuAjNDGe2JqopRQd2nknRqNStcpk49R20vOgZys2oUNDBGdsbuJ/N42fJ49ZLHK5c8Xr3k8doljzcuebz0Z+bxyiWPV/7MPF665PHGn8jj1User1zyePWSx0v/rjxe/M/K490JF6tYKgwpjNj7UcH0s/J86S/L85X/4jxf/AvyfCtc+EfL1bs7BnMVpD0k8S5F3uOni7z/ZOH8qQjgZ5ZoIy0ntoQILspU6PIBXzV36P48uSlLoAmVAlPrqbXAGhLZRaL1G8vIUUVIiEYvLTe0Q0RDbKSUrZcOktOh5Rh7Y2EGh1/V6H+qev3n1ok3ZBwhEEUV+Lgod4kJSCpWWFNhQcMZmiKLt6BFziig1ShYe1G43Z0K3tJpZP0YBW0UKxBWFKyrh+TqQ0DtkgY98qooAJyssRQLpHDbi9YdDFVB3SLJUwa4LYysxq9sF9hsI5QZdyYkRMQ0MT1gbHYN5fMhAx41rXcTS3nz6ptFhHUNjbyUrDGzM7D+AWsYqefGt2EkoXIKcQJGRyAYEiYQis4bYlN2WFEDIY3YDhgSgDlQtseOS4iKWX8sZc/zGA+wrr+ic6GUq1jaUKxKmwPlmzn05jDd6ZE18dQbhV/TXIoQue70irtm5mTFMYVK2wZVp4OaWgxWLlyf6jyEpAs5YW8LoxWNQYtJpAk1KgYU3ETubSG/nlURunPGGvN9snBjLykjDghLq3k7FARNK45lP6jcHnrugeNUYNuToyHcOSjSDEuY70HrdTkLWPE5rFkyURRYTAYi0AyJLR80EoksmuBMwzONrR4akUrad4UxJFlEsVV2byszGGJt7Zd2bleTg5UPWJZHDo9Ybo1ncQeAb2aIa91RMVz1bA/YgoW6U4kJtslYmszXyVbiDQQYgs52uidoyJEtGXydVuTMqmaDja2t/e5sb/3dbVf4cL5pHB3bU4as7zifi21In6rvVyOFbmZEqlqmAX6m038Av8f/YXhQ4d/F8Y+cXfaftwPKyZKAghleMWiJZC9MNEC1x6n8cayI6aqf6Twk1WFWe24IpTnrnWEdjdX7agil3rXssZ/KJVg5ArsHxQfF4GmVKBW1Bqwk8QqUYpUkDndWhnh72UalsaZvQGc2uOM8NyF8hD1FZwvBkNmQotaXYYShEqHAsm5NE/PH06x1DY1lExr1Ql3DCWZdw2qvVTtgk1jUQq7ASaYy1YyvnUkFBCWnq/A1c3t9X5RJVsYhRllW+xd2Nb1srUNBrwl2TtCYWJDd+yfoen2uaxEssp2irbtGGVZxqANdJcsqJl3tET22XtJnfJKUT9Lik2h8Ei98Eo1PGPPoZ2v4YGHj4BWuH1bgqgzcjzINtj749zP2Ve71F8bNmNc79mbGu19iXWe9JGwAnhPWxEJlZNmUcScinE04LmocT0RtfuTbg9niYrainAhGdj5mTPjMyOnCyMorq3dnxWy7hryXgY3uKofTI+8tXiuPvJYvvJYvvJad18QHysW20XoaVt/cuXPVkjnsNWoPZLU8UNY0kCekfXmyZoHyfZUOWzXxsbjZUr+sxRpWqIZVBJmHF7h1rVEahpTD0wrPvP20wjQopsgYw4JZI7XaD67A3g0GI2PyzScdtQar+aQXrPhZ+1VYZ/3JQqrY8/FOMPEpl/mVy/zKZX71cX67VmsJpV5WegYSpiatUmqTdnPWpGcRbdo1Oo6M+9PoQ4NoGQchBS4lUq+0CmWWxRSoPE4aYtXXBwPUsK/ZvRg6PB1DkwAvhK7hykDm6lMPZwSejEbSZVhAXOMYYWhpQerKjLOEqCe09LRKi33QbahJq/mFMjwzUvE88ohayQxNIQmiTRA7SIgNaD6ja5wnB4ukaE4uIEyO1+F2MuRQLH8l7iBDDFHTSoE7vGRVK4UTgY0WOVrgkaxHervNGmBBVGQR4PshaNMQxqfXV4T190ubw9Zl0qoe1SnV/MZsUR2NXawtAmiEg+URueC0jWUoFNLBUlgYK+fT9tl+N5Y8wdqPt7ctAm/XyiPJ4piHlSVqmWJb5Y4Oa7mjbRHrZ20RZiHysSVPcLByxMf5jcv8xmV+/WF+u0ZEuUdisZKtRc62CoOc9MfZ3b/4aoJo9c/HbQOJ/IUKu0BxK46InQ/QM3QtlKh3BujzIbpCOXFqIu3x8gH5uda6s1woXC8XSMiGFWwGnDTUs3SJfYXC4gW1RXkSBAimFDqYafZY/8yrBiBCIk0f1OfGUrJ5Mp2H5EWtMLSeLJ0Tkd/lPpRtx2PineeYG6t7C4SKTJ1RP55kTFmz/73OrA7T5HInkVca+6+MPiBtcif7RaZLctINU3hecmSWHzx1VILADZs82QRzHJ7CM6nRuB8ixQVl3KCIRMmDnpQORe3sNLoGHc2OAqyuaeNMGeJsyHnPm341Cq1Qv65XnzyVy8C5hX49YHw/AsgroOwBZg84D2noAXTLt/WHgLXaRBbQ1tCvB9B3C/16QPzuAfKfDKBrgN3b7xprTd7fXWOt+RywjyIyFz7zCNwT32ntjoSAt7P5aqzV6bEz1nqz8PnLCpxbK4vQ3r2XI4K7Zm8R3iPcj0C7Y3mKEHMWHkH2WVqEeXcqWACdB+BDNdgOwIc5jgC6wDFPD6BTveRuEW27sWQ2i3cltRn7OvjCsoSh4nfFz8MoD3DqR3OE38dQOHOT5a4u4UzK0jWE7vHz3XnCZnc/pQtW+gA8tdILxnNOvVM6wtMTK10RS/Z0hq/O/sD5J08hxf+Y0y0rbv6zz9mMz87ZPBxU+c84o6JBbt6rMph4Z6QYiadQp8eRj6j5EW1HUJ0OOWpN9YiN/ojNh8bVotfxpp0NC7mXm4+lwW+E2hho53EYjaaf6qp/+kTQvtIFP+9UkGYh0+A4Fgp3HO4r4K4oehzdp2Bx9tM5ohV5PyLuHoG3iDsJ5+MoXRcK63zQqSS0ryLJknUNtCQU2WmUFA6rsUQIYiTINC0JZS1SZi6BJaGaAoUsaojKB5R0Dv2VxwpYEAXFV8cB8/YM+4rtwrs89EXdJtqdZQq7lYEOKwNlKUOL94Vi5h0DN50CfUNcVeAzxE6V95DtYBkodjKCZJ1lmZoODixSnUwb85B2RtEriiktUZgnzhmwDJTaImrZ6IiWqRs8csEyUMrBxuCdlZUChOfnZacRYrhbGShOiUAzXxbEkx4sNTSi89aDrvThooAdWDipawaLVOsqdU0Z2GLdpQ6BFLbWZRIDRCG1bJMIwkBlWadNQA3UdkxwwUaA1V4JtHt/RsC7D+cEdnR8ARxdXyCbja/fmqwt7yKGLj9MGJaBWjo5WxFo1ipOYySrHVlstuD7+urM6S8q62p3zt7NSj8f10OjK2oyo9pH9EuG66+fhfW1OLEz7awxCixuRc/YaZuUHtKjGopFK28Na3VqFeZzoWnub4bbqfXVMC120keaDwYYeAyeokrh/JhHzCqzGYPyVzzIXu18j88irvM9LAP11xQ4aaxwGs5fqyoyux5DKge6GomDYn9mJVlglVazSy+o8Fn/E+hvcqFOcEdebMGouNRYvebZxL4tuWvUWx0BWTwe50pV2+PIEfMIqFhTmIn+yJIVRFv13ocWVVonWhgOiymdLehPGP1qwiWPYP5g4aYVg6LroYwK8dWSRlwKqvU6zlRZHSuSjg0XuAytJ2gZJZJB4wUdwa3BE5uMBwiahTX8NYdpdUkD7cds5obWHFnIx0ui8ICH5ksdU+uKG9RojMxoixRNuamtSg9gqq0Wst5bEnvlLuvMPU1uBFr8nDtM4nCCnTYOo4QucW9n3o9S8KlrUOxj0LErdhnLXmwf81hYQQWtLxHOoIhc0QJO3BOnlyuQk4a4RHtZvKHlGogFInBILZDwLhxc8RL1mLYwz/4lTnwurjRlTRpMXJmlLF0TGqOGkeckZkoQrGGkjpBTq+YP1cFUsAisxtRth4sPjoKNAvIUJmJiZGqvo+Qda1lQa8balByZJJlBTek+ePlBasqBMgojieJyFnJsaWpHhKxefmdUGf6mRigiTaXCNWfdIu/XylrRlfJkeqCVUM1t5Q0aqAQU/6LBHcJkZU/DmOkkBpJQQsMFO3EOWOzfzKrVWRg/Ffur8PTGDKbMQoFRKNt16jUIoh6EI0dkdQKOCSV6d7E2Pi9q2In3oNcmFNm3+1Sx3Ceqc8XGTzuybLTJAyqhJ4KaslzqX1UmRuK06t3MwtiH1XUPv4xB41uMi646jfHLLjKCDI48Ig5u5sbNVRvPKOKtCB9tDgYNd9V2Wk/UWasr09WjOiNotUSrGh3qzQ4GDLoDIkUSelJ1JdJNpBjPYM/S9JDtYJH/nKqkiSBKmluxs3SU97gRRQ9NTgj8OHvRsl1EMXHS0zR6Y0og07UbfG3nQVre5LHzEZNEGDbd+WI0AoDzpd+ajD5VD34Hp9+4E62qBxcjd3BiKrEQH9bdN7svRQbOx7RFeJauljTqv/V5UpuB/dt8GhHR/m+X1TsnGYWrU6LQ1psneNcCKqBztftlZCHs0hV6QmI+THsCDg7q2vHuqYly/KQZ9mKnJKpekJc1AEVhUHnfF5cgqzkU0mRgOA9FVtwIrcxUEx41vFgSLWeBFKfvEayWu2tBU0VRPaT+1HMOuemdLDFWXsuECI1mPTuP5sRc9c6WXvn77HYGzavdUKrM65kG6SNKQ4/sNA2aq0Ggdwaq+xhYZuXf15mV4Wfa5P96YRMCUPo1slAGebMixhx094AMoQssdnJoq6cTrAfgCfmpOn9RD1drbzcvMhJnimFTvfkMeRo9C5XpXCLprRWp4s1puFVU0l0JrienKURhY2kWL/idizwELgSrvG4xJS10RXE3D6Gz+B4ZnKJO4dRKgtDVZ+5cZaCnVkusGkVprB4K8NH1vE/PUc9ajanR5In5Z6ty5L1jgLuV6+rR/DEaOVjUOelaeMGRbFtFBRLk4O2sV/QM3ijgkWAZuHeHfJ84JCpgrtWlyZT0Tib9iv7U0l6PbLvpi+fN5+XKXU9w0rHm/ssrwoDKghryUasnr+W7Q+hS4+FRq/V7Iqv717vjuR6ZN28vum+frC1PzMnkm5lFYNdFK25U0I+WKKmKu+cgPJ3qmURnWpqLIsKudb0ggYtWsGaaKuKaVl1SW/HGBScXRz1OKAyh8oAcA38SdfXOUZ0MpdcNqgEpDKdbgRzZyZB2GylPboBh78bPnezs8iVqLKKPtR06dwMrX7JWMMpu0XoMbqfB3aThOpzmgYtw3c3Drp7Ahh3uCRg8z7t5+olu383h2Mvh2eTFEiG8sRGF+8jVrjVGaoBL6J05tGRTp9DSu+U6740SkZbGknkNIg/HdEwmNopE7hbKTCwQE14mU2GB99F3l7mwcavKWMrkSpGsHBR4fxoCUc1FOurzclDdwsvVYtQgErUBY0p28WNmWZYoC1y4bNpEL4/UCxcZi3Jd0zSLD01ElqWqytRUdnlrUvfvtPM82KCGTQyqWDPqtHgrghaFNxxjINYW48fdD3RL5snSiVydXS2h5ibEXQ2ltEwMNaTGMkBUVedloKgiH26/qJ7Py7xRO6C7+fPfwTwaa+583rNbgWYjtWUlqpE0lhGpRtJYRqYaSd2MGLhIgZ6L4sSp8Xfi/CUT6VjHdeu03pgpYqGogMwFsgZhMuQFB56NevNGzLNh7zWhnJjvDPzd9KQhTs7Bn7oXPehWMJi1Kah3KYiXJLsCWovKcRJPb1VWRwSrpMF3hZGDt5BP0dr6ZldG6+/pyR0Yfe+AM+0Qbc/a/qqHVfQu42F3HRe7w/iA9Y7jo71fIZ3NrlF8fbwGv9S1bj/Dim+7zK9d5lcv86uGr9IJh4NBaFuTapdJYCEwV7tDAh6xt0GdD2rpMCJXwKrW4EixKh0aGwJHl8Ua8Sxofc6MCyWeE63MFuDKysJvdkMIn3kbMijiWOU4Vpzvx/0h+XKXiN1fcFxIcLqloFqp/+U8sWc+Hm45+BkXezwcJa5eEe9neq/3p/x595IsFE83PXx244PampeTxEcS5BhjTcii73YfE8I0x51QereiWrZ2P2JCk7quelrNeccUb4ayesh1E6Tf/epXTKx+9Gv06yi8dM5LKvV+qO4xue7m34FidRTrCcW2UGwXFLuh2K8o9ptfGn5CsR0o1guK9UCxfobiXPjNmx6k8Morve1ScQt+m+Twq0eqYcfT7Y/4WSTzeG1dnXm3b6uiVO/RNOzmlXr5flqvpufT86JcXtiVC3ZlYVc+x64s7Mq56jUv9HyQM0s0u0bsEcG+8KP1c+sn2nXHbqx7i4ZVGhpy4zPchqM2jquBrCf79ki4boj1K+HiaV/4rjgIFxfh0oVwaREufU64tAiXzoSLB+HihXBx7YwDQXoGuHtjZ7iNBzEYdrzTRctHUBL2JC/p0JjlArW4jLgU1ENlRICi3hOM6gRezc3VrZGl62qF0qazc2h6icCsfkvnLPb6OI7zwz4wgyw1qy3Xcq0U9XqLNKrWuSV3MxQeodsfJRgaBg/qloRu18jCjwbMG8ARk1RTSd6PONAq02nWP+Fc9aZtsfUnzgVUS/PwimzARV3WMnEiID2SI6UHcqT4SI4UH8mR4gM59jiUzs0uXfYFYDTSo780+QvDTxYdhjceeGGxL7cHgMXHila+KAYOa0DB7zjgLWvHilN4R32KS3iPKEiNvNpkJjg2rFfVlNsE8fg+M3j8GwEovBs8FF8GggOsxKb6Dw0pD1ZqU3zhqhSUoA7cls3XM4pzEc9E8lf8G4X0LxKkWiau0RHzQEOKVUvQq/0FiJ6Yqc7qrsKgLLwKoOB9g+X9oSck4YAJZ8DhrNrfRBQb967YeA1+zgnm+ISJ3dTQaI/Tpq7HsEcoNvcymSGeKqqt1L1GzaKEEq1GJ+jUC9iUlwXyHCNrygCy7lX2ZtcrLzprnmWhYkW9K2LiupABuEWGzGk4tqjZEz0wAn8Kzkko8KNmhQV/4YN/fvOr7c2nN3/19ddvvn19//6rt6/vXz+9vtm+Dlvc0pa3stWtbV1a/d0//L38/vWbf/zF38gnfpP/NnvvNx8+fvfNp69+9+E7vDy2uUXpIW4xbTFvsWyxnrr423/8xS/+Qb49dPHu+x9eP366DB3bFvsX3jwN/+H7t+8+vfvw/TeOhTyOY4tzS2FL0lXaUpYu/nr/p1/Io19tss/w4m/evf/0+lF+SWVLdUvt1AbPv3v9+NvXr4DaD2jUtzS2NLccthwvTX/43evrp6++ef/ut99/9fbdD58+vvv1j6RilnnkLZc1g3PzHz99+OHH79CqfrG/X3/4+Pb141dvP3z69PoWzdqW+5bHludWwlaAxS//6X9xOb7296uRRbvQtXkHkpS0FaFp2UrdSvvigN++f/3m40HE0rcytjK3GrYat5q+NItvP/gANW9VluzLc/nNh+8/ffXbjx/+Dxq2rfatji91x3Y//O7ju+9/j5Zza2Fr8Ust333/9lXavn39FuyQtpa3Vrb25eGt8bvvvXH7I40/fHwnjb8BT6F139rY2tx6+GLrf/nx3be/FxK8fw+Gjife7enEuPZie1geoYcRr+etl61/GSGlh7cU1u9bH1ufXyILmO/33INhG18k3A8//hqP0zbyZ7s6PqD3w49/QMuyjfpZy/DQ8tPrv8psXj/9+BEkG+0L200b/m/dJL8Wnv4A1h99G2Mbc5vhS7ha8+/evX37/nU1n3Gb6Y80//ThD0fbvM3r9vvwUXbfvwk46zYftsKv/t//Bw==",
  ];
  const decodeSourcePayload = (b64) => JSON.parse(new TextDecoder().decode(inflateRaw(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))));
  const SOURCE_DATA = decodeSourcePayload(SOURCE_B64);
  const SOURCE_COLORS = { INK, MUTED, PAL, BLUE, BLUE_L, NAVY, GREEN, GREEN_L, RED, ORANGE, YELLOW, SKY };
  const SOURCE_ICONS = {};
  const SOURCE_GLYPHS = Object.freeze(Object.fromEntries(SOURCE_DATA.t.filter((row) => row[2] === null).map(([name, ids]) => [name, ids.map((i) => SOURCE_DATA.p[i])])));
  const registerSourceData = (data) => {
    for (const [name, ids, base, accents, scale] of data.t) {
      if (base === null) continue;
      const transform = scale ? `scale(${scale})` : undefined;
      const layers = [{ d: ids.map((i) => data.p[i]).join(" "), fill: SOURCE_COLORS[base], ...(transform ? { transform } : {}) }];
      for (const [color, accentIds] of accents) layers.push({ d: accentIds.map((i) => data.p[ids[i]]).join(" "), fill: SOURCE_COLORS[color], ...(transform ? { transform } : {}) });
      SOURCE_ICONS[name] = { layers };
    }
  };
  registerSourceData(SOURCE_DATA);
  for (const b64 of SHEET_SOURCE_B64) registerSourceData(decodeSourcePayload(b64));
  delete SOURCE_ICONS["chevron-down-thin"];
  Object.assign(COLOR_ICONS, SOURCE_ICONS, {
    // Source Omega geometry rendered filled while SOURCE_GLYPHS keeps the 3-segment array contract.
    symbols: { layers: [{ d: "M12 2C17.5228 2 22 6.47715 22 12C22 14.5534 20.7622 16.7268 19.4785 18.3008C18.7209 19.2297 17.9248 19.9758 17.3047 20.5H21.25C21.6642 20.5 22 20.8358 22 21.25C22 21.6642 21.6642 22 21.25 22H16.0791C15.5222 22 15.0646 21.5766 15.0098 21.0342L15.0039 20.9248L15.0117 20.792C15.0494 20.4866 15.216 20.215 15.4619 20.04L15.9131 19.7012C16.4979 19.2418 17.4369 18.4305 18.3154 17.3535C19.4926 15.9103 20.5 14.0652 20.5 12C20.5 7.30558 16.6944 3.5 12 3.5C7.30558 3.5 3.5 7.30558 3.5 12C3.5 14.0652 4.5074 15.9103 5.68457 17.3535C6.85574 18.7893 8.13434 19.7527 8.53809 20.04C8.81907 20.24 8.99609 20.5662 8.99609 20.9248C8.99605 21.5186 8.51473 22 7.9209 22H2.75C2.33579 22 2 21.6642 2 21.25C2 20.8358 2.33579 20.5 2.75 20.5H6.69531C6.07518 19.9758 5.27914 19.2297 4.52148 18.3008C3.2378 16.7268 2 14.5534 2 12C2 6.47715 6.47715 2 12 2Z", fill: INK }] },
    // No source counterpart: kept as the reference ribbon drawings.
    "currency-won": { layers: [shape(circle(12, 12, 8.5), PAL, BLUE, 1.6), ink2("M7.2 8.2L9.8 15.8L12 10.6L14.2 15.8L16.8 8.2", BLUE, 1.6), ink2("M8.3 11.4H15.7 M8.3 13.8H15.7", BLUE_L, 1.2)] },
    "even-odd": { layers: [shape("M4 5H10V11H4Z", BLUE_L, BLUE, 1.4), shape("M14 5H20V11H14Z", PAL, INK, 1.4), shape("M4 13H10V19H4Z", PAL, INK, 1.4), shape("M14 13H20V19H14Z", BLUE_L, BLUE, 1.4)] },
  });
  Object.freeze(COLOR_ICONS);

  const ICONS = Object.freeze({ ...STROKE_ICONS, ...COLOR_ICONS, ...SOURCE_GLYPHS });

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

  host.__CONSORSOFFICE_ICONS__ = { ICONS, createIcon, setIcon, applyIcons, syncThemeToggle };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
