(function (host) {
  "use strict";

  // Home screen template catalog, miniature paper thumbnails, and cross-window template launch
  // handoff. Reuses `doc-templates.js` (DOC/PAGES built-in templates), `pages-templates.js`
  // (`__CONSORSOFFICE_USER_TEMPLATE_STORE__`), and the workspace snapshot pipeline (SHEET/SLIDE).

  const PENDING_KEY = "consorsoffice.pending-template.v1";
  const PENDING_TTL_MS = 60 * 1000;
  const MAX_PENDING_QUEUE = 16;
  const MAX_TEMPLATE_B64_CHARS = Math.ceil((10 * 1024 * 1024) / 3) * 4;
  const VALID_USER_ID_RE = /^[0-9a-f]{16}$/;
  const VALID_TOKEN_RE = /^[A-Za-z0-9_-]{1,64}$/;
  let tokenSeq = 0;

  const CATEGORIES = Object.freeze([
    { id: "all", label: "전체" },
    { id: "DOC", label: "문서" },
    { id: "SHEET", label: "스프레드시트" },
    { id: "SLIDE", label: "프레젠테이션" },
    { id: "PAGES", label: "Pages" },
    { id: "USER", label: "나의 템플릿" },
  ]);

  const HEADER_STYLE = Object.freeze({ fontWeight: "600", fontStyle: "", textDecoration: "", fontSize: "" });
  const cell = (value, formula = "", bold = false) =>
    bold ? { value: String(value), formula: String(formula), style: HEADER_STYLE } : { value: String(value), formula: String(formula) };

  const SHEET_TEMPLATES = Object.freeze({
    "sheet:budget": {
      title: "분기별 예산표",
      cells: {
        A1: cell("항목", "", true),
        B1: cell("1분기", "", true),
        C1: cell("2분기", "", true),
        D1: cell("3분기", "", true),
        E1: cell("4분기", "", true),
        F1: cell("연간 합계", "", true),
        A2: cell("인건비"),
        B2: cell("12000"),
        C2: cell("12500"),
        D2: cell("12500"),
        E2: cell("13000"),
        F2: cell("50000", "=SUM(B2:E2)"),
        A3: cell("운영비"),
        B3: cell("4200"),
        C3: cell("4500"),
        D3: cell("4300"),
        E3: cell("4800"),
        F3: cell("17800", "=SUM(B3:E3)"),
        A4: cell("마케팅"),
        B4: cell("3000"),
        C4: cell("3500"),
        D4: cell("4000"),
        E4: cell("4500"),
        F4: cell("15000", "=SUM(B4:E4)"),
        A5: cell("합계", "", true),
        B5: cell("19200", "=SUM(B2:B4)", true),
        C5: cell("20500", "=SUM(C2:C4)", true),
        D5: cell("20800", "=SUM(D2:D4)", true),
        E5: cell("22300", "=SUM(E2:E4)", true),
        F5: cell("82800", "=SUM(F2:F4)", true),
      },
    },
    "sheet:schedule": {
      title: "프로젝트 일정표",
      cells: {
        A1: cell("단계", "", true),
        B1: cell("작업 항목", "", true),
        C1: cell("담당자", "", true),
        D1: cell("마감일", "", true),
        E1: cell("진행률(%)", "", true),
        A2: cell("1단계"),
        B2: cell("요구사항 정의"),
        C2: cell("기획팀"),
        D2: cell("2026-01-15"),
        E2: cell("100"),
        A3: cell("2단계"),
        B3: cell("설계 및 시안"),
        C3: cell("디자인팀"),
        D3: cell("2026-02-01"),
        E3: cell("80"),
        A4: cell("3단계"),
        B4: cell("구현 및 검증"),
        C4: cell("개발팀"),
        D4: cell("2026-02-28"),
        E4: cell("45"),
        A5: cell("평균", "", true),
        E5: cell("75", "=AVERAGE(E2:E4)", true),
      },
    },
    "sheet:expense": {
      title: "지출 결의서",
      cells: {
        A1: cell("일자", "", true),
        B1: cell("적요", "", true),
        C1: cell("구분", "", true),
        D1: cell("금액", "", true),
        A2: cell("2026-01-05"),
        B2: cell("사무용품 구매"),
        C2: cell("소모품비"),
        D2: cell("145000"),
        A3: cell("2026-01-12"),
        B3: cell("팀 회의 다과"),
        C3: cell("복리후생비"),
        D3: cell("68000"),
        A4: cell("2026-01-19"),
        B4: cell("출장 교통비"),
        C4: cell("여비교통비"),
        D4: cell("92000"),
        A5: cell("합계", "", true),
        D5: cell("305000", "=SUM(D2:D4)", true),
      },
    },
  });

  const SLIDE_TEMPLATES = Object.freeze({
    "slide:marketing": [
      { title: "브랜드 마케팅 제안서", lower: "2026 전략 기획 · 마케팅팀", layout: "titleSlide" },
      { title: "핵심 전략", lower: "• 타깃 고객 세분화\n• 채널별 캠페인 통합\n• 성과 지표 기반 최적화", layout: "titleAndContent" },
      { title: "실행 일정", lower: "• 1단계: 브랜드 포지셔닝 확정\n• 2단계: 콘텐츠 제작 및 배포\n• 3단계: 전환율 분석 및 개선", layout: "titleAndContent" },
    ],
    "slide:quarterly": [
      { title: "분기 실적 보고서", lower: "핵심 성과 요약 및 차기 계획", layout: "titleSlide" },
      { title: "주요 성과 지표", lower: "• 매출 목표 달성률 108%\n• 신규 고객 유입 전분기 대비 22% 증가\n• 운영 비용 6% 절감", layout: "titleAndContent" },
      { title: "다음 분기 중점 과제", lower: "• 핵심 제품 품질 고도화\n• 고객 지원 응답 속도 단축\n• 신규 파트너십 확대", layout: "titleAndContent" },
    ],
  });

  const CATALOG = Object.freeze([
    { id: "doc:report", kind: "DOC", docTemplateId: "report", name: "업무 보고서", category: "DOC", tag: "보고서", thumb: "report", wide: false },
    { id: "doc:proposal", kind: "DOC", docTemplateId: "proposal", name: "기안문", category: "DOC", tag: "공문", thumb: "proposal", wide: false },
    { id: "doc:minutes", kind: "DOC", docTemplateId: "minutes", name: "회의록", category: "DOC", tag: "회의", thumb: "minutes", wide: false },
    { id: "sheet:budget", kind: "SHEET", name: "분기별 예산표", category: "SHEET", tag: "차트·표", thumb: "chart", wide: false },
    { id: "slide:marketing", kind: "SLIDE", name: "마케팅 제안서", category: "SLIDE", tag: "발표", thumb: "marketing", wide: true },
    { id: "doc:resume", kind: "DOC", docTemplateId: "resume", name: "이력서", category: "DOC", tag: "인사", thumb: "resume", wide: false },
    { id: "doc:blank", kind: "DOC", docTemplateId: "blank", name: "빈 문서", category: "DOC", tag: "기본", thumb: "blank", wide: false },
    { id: "sheet:schedule", kind: "SHEET", name: "프로젝트 일정표", category: "SHEET", tag: "일정", thumb: "schedule", wide: false },
    { id: "sheet:expense", kind: "SHEET", name: "지출 결의서", category: "SHEET", tag: "회계", thumb: "expense", wide: false },
    { id: "slide:quarterly", kind: "SLIDE", name: "분기 실적 보고", category: "SLIDE", tag: "발표", thumb: "quarterly", wide: true },
    { id: "pages:report", kind: "PAGES", docTemplateId: "report", name: "Pages 보고서", category: "PAGES", tag: "Pages", thumb: "pages-report", wide: false },
    { id: "pages:minutes", kind: "PAGES", docTemplateId: "minutes", name: "Pages 회의록", category: "PAGES", tag: "Pages", thumb: "pages-minutes", wide: false },
  ]);

  const FEATURED_IDS = Object.freeze(["doc:report", "doc:proposal", "doc:minutes", "sheet:budget", "slide:marketing"]);

  function findTemplate(id) {
    return CATALOG.find((item) => item.id === id) || null;
  }

  function featuredTemplates() {
    return FEATURED_IDS.map((id) => findTemplate(id)).filter(Boolean);
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  const TPL_FONT = "-apple-system, BlinkMacSystemFont, 'Malgun Gothic', sans-serif";

  function add(parent, ...children) {
    for (const child of children) parent.appendChild(child);
  }

  function renderThumb(document, entry) {
    const safeEntry = entry && typeof entry === "object" ? entry : {};
    const isWide = Boolean(safeEntry.wide);
    const kind = String(safeEntry.thumb || "blank");
    const paper = document.createElement("div");
    paper.className = "home-tpl-paper is-" + kind + (isWide ? " is-wide" : "");
    paper.setAttribute("aria-hidden", "true");

    const mk = typeof document.createElementNS === "function"
      ? (tag) => document.createElementNS(SVG_NS, tag)
      : (tag) => document.createElement(tag);
    const svg = mk("svg");
    const W = isWide ? 168 : 118;
    const H = isWide ? 110 : 152;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "home-tpl-svg");
    svg.setAttribute("aria-hidden", "true");

    const put = (tag, attrs, text) => {
      const n = mk(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      if (text !== undefined) n.textContent = text;
      svg.appendChild(n);
      return n;
    };
    const rect = (x, y, w, h, fill, extra = {}) => put("rect", { x, y, width: w, height: h, fill, ...extra });
    const line = (x1, y1, x2, y2, stroke, sw = 1, extra = {}) => put("line", { x1, y1, x2, y2, stroke, "stroke-width": sw, ...extra });
    const path = (d, attrs) => put("path", { d, ...attrs });
    const txt = (x, y, s, size, fill, extra = {}) =>
      put("text", { x, y, fill, "font-size": size, "font-family": TPL_FONT, "font-weight": 700, ...extra }, s);
    const bars = (x, y, widths, gap = 6, h = 2.6, fill = "#cbd5e1") =>
      widths.forEach((w, i) => rect(x, y + i * gap, w, h, fill, { rx: 1.3 }));

    // White paper base
    rect(0, 0, W, H, "#ffffff");

    if (kind === "report") {
      rect(0, 0, W, 5, "#1d3b72");
      txt(59, 17, "REPORT", 5.5, "#64748b", { "text-anchor": "middle", "letter-spacing": "1.2" });
      txt(59, 27, "업무 보고서", 9.2, "#1e293b", { "text-anchor": "middle" });
      // Architectural editorial cover illustration
      rect(10, 34, 98, 56, "#1e293b", { rx: 2 });
      rect(10, 34, 98, 36, "#334155", { rx: 2 });
      path("M10 70L34 46L52 60L76 39L108 66V70Z", { fill: "#475569" });
      for (let i = 0; i < 6; i += 1) rect(18 + i * 14, 48 + (i % 2) * 5, 7, 22 - (i % 2) * 5, "#64748b", { rx: 1 });
      rect(10, 70, 98, 20, "#0f172a");
      rect(16, 76, 46, 3, "#e2e8f0", { rx: 1.5 });
      rect(16, 82, 30, 2.2, "#d4a234", { rx: 1 });
      // Two-column summary lines below cover
      bars(10, 98, [44, 40, 44, 34, 42], 6.5, 2.5, "#cbd5e1");
      bars(62, 98, [46, 42, 38, 46, 28], 6.5, 2.5, "#cbd5e1");
      rect(10, 136, 98, 1, "#e2e8f0");
      rect(10, 141, 28, 2.4, "#94a3b8", { rx: 1 });
      rect(86, 139, 22, 7, "#eff6ff", { rx: 3.5 });
      txt(97, 144.3, "DOCX", 4.6, "#2563eb", { "text-anchor": "middle" });
    } else if (kind === "proposal") {
      rect(0, 0, W, 4, "#2563eb");
      txt(36, 21, "기 안 문", 10.5, "#1d4ed8", { "text-anchor": "middle" });
      // Top-right 3-column Korean approval grid (결재란)
      rect(64, 10, 44, 21, "#f8fafc", { stroke: "#94a3b8", "stroke-width": 0.7 });
      rect(64, 10, 44, 6.5, "#dbeafe", { stroke: "#94a3b8", "stroke-width": 0.7 });
      line(78.7, 10, 78.7, 31, "#94a3b8", 0.6);
      line(93.3, 10, 93.3, 31, "#94a3b8", 0.6);
      // Metadata header table
      rect(10, 38, 98, 28, "#ffffff", { stroke: "#cbd5e1", "stroke-width": 0.7 });
      rect(10, 38, 24, 28, "#eff6ff");
      for (const y of [47.3, 56.6]) line(10, y, 108, y, "#cbd5e1", 0.6);
      line(34, 38, 34, 66, "#cbd5e1", 0.6);
      bars(14, 41.5, [15, 13, 16], 9.3, 2.3, "#60a5fa");
      bars(39, 41.5, [54, 62, 40], 9.3, 2.3, "#94a3b8");
      // Body section
      rect(10, 74, 32, 3, "#2563eb", { rx: 1.5 });
      bars(10, 82, [96, 92, 98, 84, 94, 72], 6.8, 2.4, "#cbd5e1");
      // Footer date & stamp mark
      rect(40, 129, 38, 2.6, "#94a3b8", { rx: 1.3 });
      put("circle", { cx: 88, cy: 136, r: 5.5, fill: "none", stroke: "#dc2626", "stroke-width": 1 });
      put("circle", { cx: 88, cy: 136, r: 2.2, fill: "#fca5a5" });
    } else if (kind === "minutes") {
      rect(0, 0, W, 3.5, "#334155");
      txt(59, 18, "회 의 록", 9.5, "#0f172a", { "text-anchor": "middle" });
      // Structured metadata form grid
      rect(10, 25, 98, 30, "#ffffff", { stroke: "#cbd5e1", "stroke-width": 0.7 });
      rect(10, 25, 22, 30, "#f1f5f9");
      rect(59, 25, 22, 20, "#f1f5f9");
      for (const y of [35, 45]) line(10, y, 108, y, "#cbd5e1", 0.6);
      line(32, 25, 32, 55, "#cbd5e1", 0.6);
      line(59, 25, 59, 45, "#cbd5e1", 0.6);
      line(81, 25, 81, 45, "#cbd5e1", 0.6);
      bars(14, 29, [13, 14, 12], 10, 2.2, "#64748b");
      bars(36, 29, [19, 16, 62], 10, 2.2, "#cbd5e1");
      // Agenda bullets
      rect(10, 63, 30, 3, "#334155", { rx: 1.5 });
      for (let i = 0; i < 4; i += 1) {
        put("circle", { cx: 13, cy: 74 + i * 9.5, r: 1.8, fill: "#2563eb" });
        rect(18, 72.7 + i * 9.5, i === 3 ? 64 : 84 - (i % 2) * 10, 2.5, "#cbd5e1", { rx: 1.2 });
      }
      // Action items box
      rect(10, 113, 98, 28, "#f8fafc", { stroke: "#cbd5e1", "stroke-width": 0.7, rx: 2 });
      rect(15, 118, 28, 2.6, "#475569", { rx: 1.3 });
      bars(15, 125, [80, 68], 6.5, 2.2, "#cbd5e1");
    } else if (kind === "chart") {
      rect(0, 0, W, 4, "#2ea043");
      txt(59, 17, "분기별 예산표", 8.5, "#166534", { "text-anchor": "middle" });
      // Chart area with horizontal gridlines & multi-series grouped bars
      for (let i = 0; i < 4; i += 1) line(12, 26 + i * 11, 106, 26 + i * 11, "#e2e8f0", 0.6);
      const barData = [[18, 20, "#2ea043"], [26, 28, "#2563eb"], [38, 16, "#2ea043"], [46, 24, "#2563eb"], [58, 26, "#2ea043"], [66, 33, "#2563eb"], [78, 22, "#2ea043"], [86, 30, "#f59e0b"], [96, 19, "#2ea043"]];
      for (const [bx, bh, bf] of barData) rect(bx, 59 - bh, 6, bh, bf, { rx: 1 });
      line(12, 59, 106, 59, "#94a3b8", 0.8);
      // Mini spreadsheet table
      rect(10, 66, 98, 42, "#ffffff", { stroke: "#cbd5e1", "stroke-width": 0.7 });
      rect(10, 66, 98, 9, "#dcfce7");
      for (let r = 1; r <= 3; r += 1) {
        if (r % 2 === 0) rect(10.5, 66 + r * 9, 97, 9, "#f8fafc");
        line(10, 66 + r * 9, 108, 66 + r * 9, "#e2e8f0", 0.6);
      }
      for (const cx of [38, 61, 84]) line(cx, 66, cx, 108, "#e2e8f0", 0.6);
      // Mini sparkline chart below table
      rect(10, 114, 98, 28, "#f8fafc", { stroke: "#e2e8f0", "stroke-width": 0.7, rx: 2 });
      path("M16 135L34 127L52 131L70 121L88 124L102 118", { fill: "none", stroke: "#2ea043", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" });
      path("M16 137L34 133L52 128L70 130L88 122L102 125", { fill: "none", stroke: "#2563eb", "stroke-width": 1.3, "stroke-linecap": "round", "stroke-linejoin": "round", opacity: 0.75 });
    } else if (kind === "schedule") {
      rect(0, 0, W, 4, "#2ea043");
      txt(59, 18, "프로젝트 일정표", 8.5, "#166534", { "text-anchor": "middle" });
      rect(10, 26, 98, 10, "#dcfce7", { rx: 1.5 });
      for (let i = 0; i < 4; i += 1) line(38 + i * 19, 36, 38 + i * 19, 128, "#e2e8f0", 0.7);
      const rows = [[42, 34, 34, "#2ea043"], [58, 46, 44, "#2563eb"], [74, 58, 38, "#0d9488"], [90, 42, 48, "#e88918"], [106, 68, 32, "#2ea043"]];
      for (const [ry, gx, gw, gc] of rows) {
        rect(12, ry + 2.5, 20, 3, "#94a3b8", { rx: 1.2 });
        rect(gx, ry, gw, 8, gc, { rx: 4 });
        line(10, ry + 12, 108, ry + 12, "#f1f5f9", 0.7);
      }
      path("M96 125L100 129L96 133L92 129Z", { fill: "#df4f26" });
      bars(10, 135, [54, 38], 5.5, 2.2, "#cbd5e1");
    } else if (kind === "expense") {
      rect(0, 0, W, 4, "#2ea043");
      txt(59, 18, "지출 결의서", 9, "#166534", { "text-anchor": "middle" });
      rect(10, 26, 98, 15, "#f0fdf4", { stroke: "#86efac", "stroke-width": 0.8, rx: 2 });
      rect(16, 32, 30, 3, "#166534", { rx: 1.5 });
      rect(72, 31.5, 28, 4, "#2ea043", { rx: 2 });
      rect(10, 47, 98, 66, "#ffffff", { stroke: "#cbd5e1", "stroke-width": 0.7 });
      rect(10, 47, 98, 10, "#dcfce7");
      for (let r = 1; r <= 5; r += 1) line(10, 47 + r * 11, 108, 47 + r * 11, "#e2e8f0", 0.6);
      rect(10, 102, 98, 11, "#f0fdf4");
      for (const cx of [34, 68, 86]) line(cx, 47, cx, 113, "#e2e8f0", 0.6);
      rect(56, 121, 52, 20, "#f8fafc", { stroke: "#cbd5e1", "stroke-width": 0.7 });
      line(73.3, 121, 73.3, 141, "#cbd5e1", 0.6);
      line(90.6, 121, 90.6, 141, "#cbd5e1", 0.6);
    } else if (kind === "marketing") {
      // 16:9 presentation slide with crisp coral & gold corner accents
      path("M0 0H42L0 34Z", { fill: "#df4f26" });
      path("M0 0H24L0 19Z", { fill: "#f59e0b" });
      path("M168 110H132L168 82Z", { fill: "#fee2e2" });
      txt(84, 38, "BRAND STRATEGY", 6, "#94a3b8", { "text-anchor": "middle", "letter-spacing": "1.6" });
      txt(84, 56, "마케팅 제안서", 13.5, "#c83c1c", { "text-anchor": "middle" });
      rect(60, 64, 48, 2.5, "#df4f26", { rx: 1.2 });
      rect(52, 74, 64, 2.8, "#cbd5e1", { rx: 1.4 });
      rect(68, 82, 32, 2.2, "#e2e8f0", { rx: 1.1 });
      put("circle", { cx: 76, cy: 97, r: 2, fill: "#df4f26" });
      put("circle", { cx: 84, cy: 97, r: 2, fill: "#cbd5e1" });
      put("circle", { cx: 92, cy: 97, r: 2, fill: "#cbd5e1" });
    } else if (kind === "quarterly") {
      // Executive split 16:9 slide
      rect(0, 0, 56, H, "#0f294e");
      const kpiBars = [[12, 24, "#38bdf8"], [23, 38, "#60a5fa"], [34, 30, "#d4a234"], [45, 48, "#f59e0b"]];
      for (const [kx, kh, kf] of kpiBars) rect(kx, 82 - kh, 7, kh, kf, { rx: 1.5 });
      line(10, 82, 52, 82, "#475569", 0.8);
      txt(112, 34, "분기 실적 보고", 11.5, "#0f172a", { "text-anchor": "middle" });
      rect(88, 41, 48, 2.4, "#df4f26", { rx: 1.2 });
      rect(66, 52, 42, 24, "#fff7ed", { stroke: "#fdba74", "stroke-width": 0.8, rx: 3 });
      txt(87, 67, "108%", 9.5, "#c2410c", { "text-anchor": "middle" });
      rect(114, 52, 42, 24, "#eff6ff", { stroke: "#93c5fd", "stroke-width": 0.8, rx: 3 });
      txt(135, 67, "+22%", 9.5, "#1d4ed8", { "text-anchor": "middle" });
      bars(66, 86, [88, 64], 6, 2.5, "#cbd5e1");
    } else if (kind === "resume") {
      rect(0, 0, 38, H, "#f1f5f9");
      put("circle", { cx: 19, cy: 26, r: 11, fill: "#2563eb" });
      put("circle", { cx: 19, cy: 23, r: 3.6, fill: "#ffffff" });
      path("M12 33A7.5 6 0 0 1 26 33Z", { fill: "#ffffff" });
      bars(7, 48, [24, 18, 22], 6.5, 2.4, "#94a3b8");
      rect(7, 74, 24, 3, "#cbd5e1", { rx: 1.5 });
      rect(7, 74, 19, 3, "#2563eb", { rx: 1.5 });
      rect(7, 82, 24, 3, "#cbd5e1", { rx: 1.5 });
      rect(7, 82, 15, 3, "#2563eb", { rx: 1.5 });
      rect(7, 90, 24, 3, "#cbd5e1", { rx: 1.5 });
      rect(7, 90, 21, 3, "#2563eb", { rx: 1.5 });
      // Right main column
      rect(46, 16, 46, 5, "#1e293b", { rx: 2 });
      rect(46, 25, 30, 2.6, "#2563eb", { rx: 1.3 });
      line(46, 34, 108, 34, "#e2e8f0", 0.8);
      for (let i = 0; i < 3; i += 1) {
        const y = 43 + i * 32;
        put("circle", { cx: 49, cy: y + 1.5, r: 2.2, fill: "#2563eb" });
        rect(55, y, 34, 3, "#475569", { rx: 1.4 });
        bars(55, y + 7, [50, 44, 36], 5.5, 2.2, "#cbd5e1");
      }
    } else if (kind === "pages-report") {
      rect(0, 0, W, 5, "#e88918");
      txt(59, 21, "Pages 보고서", 8.8, "#9a3412", { "text-anchor": "middle" });
      rect(10, 29, 98, 52, "#fff7ed", { rx: 3 });
      path("M10 81L44 48L72 68L92 50L108 66V81Z", { fill: "#fb923c" });
      path("M10 81L34 62L62 76L88 58L108 74V81Z", { fill: "#ea580c" });
      put("circle", { cx: 88, cy: 42, r: 7, fill: "#fde047" });
      rect(10, 89, 3, 18, "#e88918", { rx: 1.5 });
      bars(17, 90, [86, 78, 62], 6.2, 2.4, "#94a3b8");
      bars(10, 116, [44, 42, 36], 6.2, 2.3, "#cbd5e1");
      bars(62, 116, [46, 40, 44], 6.2, 2.3, "#cbd5e1");
    } else if (kind === "pages-minutes") {
      rect(0, 0, W, 5, "#e88918");
      txt(59, 21, "Pages 회의록", 8.8, "#9a3412", { "text-anchor": "middle" });
      rect(10, 29, 98, 12, "#fff7ed", { stroke: "#fed7aa", "stroke-width": 0.7, rx: 3 });
      rect(16, 33.5, 36, 3, "#ea580c", { rx: 1.5 });
      rect(70, 33.5, 32, 3, "#fb923c", { rx: 1.5 });
      rect(10, 48, 98, 42, "#ffffff", { stroke: "#fed7aa", "stroke-width": 0.7, rx: 2 });
      rect(10, 48, 98, 9, "#ffedd5");
      for (const y of [57, 68, 79]) line(10, y, 108, y, "#fed7aa", 0.6);
      line(44, 48, 44, 90, "#fed7aa", 0.6);
      for (let i = 0; i < 4; i += 1) {
        rect(11, 99 + i * 10, 4.5, 4.5, "none", { stroke: "#e88918", "stroke-width": 1, rx: 1 });
        rect(20, 100 + i * 10, 82 - (i % 2) * 14, 2.5, "#cbd5e1", { rx: 1.2 });
      }
    } else if (kind === "user") {
      const rawName = String(safeEntry.name || "나의 템플릿").trim() || "나의 템플릿";
      const label = rawName.length > 10 ? rawName.slice(0, 9).trimEnd() + "…" : rawName;
      rect(0, 0, W, 5, "#6258d3");
      txt(59, 24, label, 8.2, "#4338ca", { "text-anchor": "middle" });
      rect(12, 34, 94, 24, "#eef2ff", { rx: 3 });
      path("M59 39L61 43.2L65.6 43.8L62.2 47L63 51.6L59 49.4L55 51.6L55.8 47L52.4 43.8L57 43.2Z", { fill: "#6258d3" });
      bars(12, 68, [94, 86, 92, 74, 88, 60], 8.5, 2.6, "#cbd5e1");
    } else {
      // Blank document with subtle margin guides and dog-ear corner
      path("M96 0L118 22H96Z", { fill: "#f1f5f9" });
      path("M96 0V22H118", { fill: "none", stroke: "#cbd5e1", "stroke-width": 0.9 });
      line(14, 16, 20, 16, "#cbd5e1", 0.8);
      line(14, 16, 14, 22, "#cbd5e1", 0.8);
      line(14, 136, 20, 136, "#cbd5e1", 0.8);
      line(14, 130, 14, 136, "#cbd5e1", 0.8);
      line(98, 136, 104, 136, "#cbd5e1", 0.8);
      line(104, 130, 104, 136, "#cbd5e1", 0.8);
      rect(22, 30, 1.5, 11, "#2563eb", { rx: 0.7 });
      rect(27, 34, 42, 2.5, "#e2e8f0", { rx: 1.2 });
    }

    add(paper, svg);
    return paper;
  }

  function makePendingToken() {
    tokenSeq += 1;
    return "t" + Date.now().toString(36) + "_" + tokenSeq.toString(36);
  }

  function normalizePendingItem(raw, now) {
    if (!raw || typeof raw !== "object") return null;
    const age = now - Number(raw.ts || 0);
    if (!Number.isFinite(age) || age < 0 || age > PENDING_TTL_MS) return null;
    if (typeof raw.id !== "string" || typeof raw.kind !== "string" || !raw.id || !raw.kind) return null;
    const item = { id: raw.id, kind: raw.kind, ts: Number(raw.ts) };
    if (typeof raw.token === "string" && VALID_TOKEN_RE.test(raw.token)) item.token = raw.token;
    if (typeof raw.userTemplateId === "string" && VALID_USER_ID_RE.test(raw.userTemplateId)) {
      item.userTemplateId = raw.userTemplateId;
    }
    return item;
  }

  function readPendingQueue(storage, now) {
    let raw = null;
    try {
      raw = storage.getItem(PENDING_KEY);
    } catch {
      return { items: [], dirty: false };
    }
    if (!raw || typeof raw !== "string") return { items: [], dirty: false };
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const items = [];
      for (const entry of list) {
        const clean = normalizePendingItem(entry, now);
        if (clean) items.push(clean);
        if (items.length >= MAX_PENDING_QUEUE) break;
      }
      return { items, dirty: items.length !== list.length || !Array.isArray(parsed) };
    } catch {
      // Fail-closed on corrupt storage: wipe the damaged key.
      try {
        storage.removeItem(PENDING_KEY);
      } catch {
        // ignore
      }
      return { items: [], dirty: false };
    }
  }

  function writePendingQueue(storage, items) {
    try {
      if (!items.length) storage.removeItem(PENDING_KEY);
      else storage.setItem(PENDING_KEY, JSON.stringify(items.slice(-MAX_PENDING_QUEUE)));
      return true;
    } catch {
      return false;
    }
  }

  function queuePending(entry, env) {
    const targetEnv = env || host;
    const storage = targetEnv?.localStorage;
    if (!storage || !entry || typeof entry.id !== "string" || typeof entry.kind !== "string") return null;
    const now = Date.now();
    const token = makePendingToken();
    const payload = { id: entry.id, kind: entry.kind, ts: now, token };
    if (typeof entry.userTemplateId === "string" && VALID_USER_ID_RE.test(entry.userTemplateId)) {
      payload.userTemplateId = entry.userTemplateId;
    }
    const { items } = readPendingQueue(storage, now);
    items.push(payload);
    return writePendingQueue(storage, items) ? token : null;
  }

  function cancelPending(token, env) {
    if (typeof token !== "string" || !VALID_TOKEN_RE.test(token)) return false;
    const targetEnv = env || host;
    const storage = targetEnv?.localStorage;
    if (!storage) return false;
    const { items } = readPendingQueue(storage, Date.now());
    const next = items.filter((item) => item.token !== token);
    if (next.length === items.length) return false;
    return writePendingQueue(storage, next);
  }

  function matchesTarget(pending, module, flavor) {
    const wanted = String(pending.kind || "").toUpperCase();
    const mod = String(module || "").toUpperCase();
    if (wanted === "PAGES") return mod === "DOC" && String(flavor || "").toLowerCase() === "pages";
    return wanted === mod;
  }

  function consumePending(env, target) {
    const targetEnv = env || host;
    const storage = targetEnv?.localStorage;
    if (!storage) return null;
    const { items, dirty } = readPendingQueue(storage, Date.now());
    if (items.length === 0) {
      if (dirty) writePendingQueue(storage, []);
      return null;
    }
    const idx = target
      ? items.findIndex((item) => matchesTarget(item, target.module, target.flavor))
      : 0;
    if (idx < 0) {
      if (dirty) writePendingQueue(storage, items);
      return null;
    }
    const [matched] = items.splice(idx, 1);
    writePendingQueue(storage, items);
    return matched;
  }

  function decodeBase64(b64, targetEnv) {
    const text = String(b64 || "").trim();
    if (!text || text.length > MAX_TEMPLATE_B64_CHARS) return null;
    const shared = (targetEnv?.__CONSORSOFFICE_SHEET_UTILS__ || host.__CONSORSOFFICE_SHEET_UTILS__)?.base64ToBytes;
    if (typeof shared === "function") {
      try {
        return shared(text, targetEnv?.atob || host.atob);
      } catch {
        return null;
      }
    }
    try {
      const atobFn = targetEnv?.atob || host.atob;
      const raw = typeof atobFn === "function" ? atobFn(text) : Buffer.from(text, "base64").toString("binary");
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
      return bytes;
    } catch {
      return null;
    }
  }

  async function applyUserTemplateById(doc, rawId, targetEnv) {
    if (!VALID_USER_ID_RE.test(String(rawId || ""))) return false;
    const store = targetEnv?.__CONSORSOFFICE_USER_TEMPLATE_STORE__ || host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
    const api = targetEnv?.__CONSORSOFFICE_WORKSPACE_API__ || host.__CONSORSOFFICE_WORKSPACE_API__;
    if (!store?.read || !api?.openDocumentFromBytes) return false;
    try {
      const payload = await store.read(rawId);
      const bytes = decodeBase64(payload?.base64, targetEnv);
      if (!bytes || bytes.length === 0) return false;
      const opened = await api.openDocumentFromBytes(payload.fileName || (payload.name + "." + payload.format), bytes);
      if (opened?.ok !== true) return false;
      const bridge = targetEnv?.__CONSORSOFFICE_DESKTOP_BRIDGE__ || host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (bridge?.isAvailable?.() && typeof bridge.windowCommand === "function") {
        await bridge.windowCommand("abandonTrackedOpen", {}).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async function applyPending({ document, env, module, flavor }) {
    const targetEnv = env || host;
    const pending = consumePending(targetEnv, { module, flavor });
    if (!pending) return false;

    if (pending.userTemplateId) {
      return applyUserTemplateById(document, pending.userTemplateId, targetEnv);
    }

    const tpl = findTemplate(pending.id);
    if (!tpl) return false;

    if (tpl.kind === "DOC" || tpl.kind === "PAGES") {
      const docTemplates = targetEnv?.__CONSORSOFFICE_DOC_TEMPLATES__ || host.__CONSORSOFFICE_DOC_TEMPLATES__;
      if (!docTemplates?.applyTemplate) return false;
      return Boolean(docTemplates.applyTemplate(document, tpl.docTemplateId || "blank", null));
    }

    const capture = targetEnv?.__CONSORSOFFICE_CAPTURE_SNAPSHOT__ || host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__;
    const restore = targetEnv?.__CONSORSOFFICE_RESTORE_SNAPSHOT__ || host.__CONSORSOFFICE_RESTORE_SNAPSHOT__;
    if (typeof capture !== "function" || typeof restore !== "function") return false;

    if (tpl.kind === "SHEET") {
      const def = SHEET_TEMPLATES[tpl.id];
      if (!def) return false;
      const snap = capture(false);
      if (!snap) return false;
      snap.sheets = { Sheet1: structuredClone(def.cells) };
      snap.sheetOrder = ["Sheet1"];
      snap.activeSheetName = "Sheet1";
      snap.activeSheetCellRef = "A1";
      snap.sheetRowCounts = { Sheet1: 12 };
      await restore(snap, null, { source: "user" });
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = "서식 파일 적용: " + tpl.name;
      return true;
    }

    if (tpl.kind === "SLIDE") {
      const slidesDef = SLIDE_TEMPLATES[tpl.id];
      if (!slidesDef) return false;
      const snap = capture(false);
      if (!snap) return false;
      const emptyStyle = (targetEnv?.__CONSORSOFFICE_RIBBON_CATALOG__ || host.__CONSORSOFFICE_RIBBON_CATALOG__)?.createEmptySlideStyleFields?.() || {};
      snap.slides = slidesDef.map((s) => ({
        title: s.title,
        lower: s.lower,
        notes: "",
        transition: "none",
        ...emptyStyle,
        layout: s.layout,
      }));
      snap.activeSlideIndex = 0;
      await restore(snap, null, { source: "user" });
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = "서식 파일 적용: " + tpl.name;
      return true;
    }

    return false;
  }

  host.__CONSORSOFFICE_HOME_TEMPLATES__ = {
    CATEGORIES,
    CATALOG,
    FEATURED_IDS,
    PENDING_KEY,
    findTemplate,
    featuredTemplates,
    renderThumb,
    queuePending,
    cancelPending,
    consumePending,
    applyPending,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
