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

  function add(parent, ...children) {
    for (const child of children) parent.appendChild(child);
  }

  function renderThumb(document, entry) {
    const el = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const isWide = Boolean(entry.wide);
    const kind = String(entry.thumb || "blank");
    const paper = el("div", "home-tpl-paper is-" + kind + (isWide ? " is-wide" : ""));
    paper.setAttribute("aria-hidden", "true");

    if (kind === "report" || kind === "pages-report") {
      add(
        paper,
        el("div", "home-tpl-mini-title" + (kind === "pages-report" ? " is-pages" : ""), entry.name),
        el("div", "home-tpl-mini-banner" + (kind === "pages-report" ? " is-pages" : "")),
        el("div", "home-tpl-mini-line is-strong"),
        el("div", "home-tpl-mini-line"),
        el("div", "home-tpl-mini-line is-short"),
      );
    } else if (kind === "proposal") {
      add(
        paper,
        el("div", "home-tpl-mini-title is-accent", "기 안 문"),
        el("div", "home-tpl-mini-mosaic"),
        el("div", "home-tpl-mini-line"),
        el("div", "home-tpl-mini-line is-short"),
      );
    } else if (kind === "minutes" || kind === "pages-minutes") {
      const tbl = el("div", "home-tpl-mini-table");
      for (let i = 0; i < 6; i += 1) add(tbl, el("div", "home-tpl-mini-cell"));
      add(
        paper,
        el("div", "home-tpl-mini-title" + (kind === "pages-minutes" ? " is-pages" : ""), entry.name),
        tbl,
        el("div", "home-tpl-mini-line"),
        el("div", "home-tpl-mini-line is-short"),
      );
    } else if (kind === "chart") {
      const bars = el("div", "home-tpl-mini-bars");
      for (const h of ["is-b1", "is-b2", "is-b3", "is-b4", "is-b5"]) add(bars, el("div", "home-tpl-mini-bar " + h));
      const tbl = el("div", "home-tpl-mini-table is-sheet");
      for (let i = 0; i < 6; i += 1) add(tbl, el("div", "home-tpl-mini-cell"));
      add(paper, el("div", "home-tpl-mini-title is-sheet", entry.name), bars, tbl);
    } else if (kind === "schedule") {
      const gantt = el("div", "home-tpl-mini-gantt");
      for (const cls of ["is-g1", "is-g2", "is-g3", "is-g4"]) add(gantt, el("div", "home-tpl-mini-gantt-bar " + cls));
      add(paper, el("div", "home-tpl-mini-title is-sheet", entry.name), gantt, el("div", "home-tpl-mini-line is-short"));
    } else if (kind === "expense") {
      const tbl = el("div", "home-tpl-mini-table is-sheet");
      for (let i = 0; i < 12; i += 1) add(tbl, el("div", "home-tpl-mini-cell"));
      add(paper, el("div", "home-tpl-mini-title is-sheet", entry.name), tbl, el("div", "home-tpl-mini-line is-strong"));
    } else if (kind === "marketing" || kind === "quarterly") {
      add(
        paper,
        el("div", "home-tpl-mini-slide-kicker", entry.tag || "발표"),
        el("div", "home-tpl-mini-slide-title", entry.name),
        el("div", "home-tpl-mini-slide-rule"),
        el("div", "home-tpl-mini-line is-short"),
      );
    } else if (kind === "resume") {
      const head = el("div", "home-tpl-mini-resume-head");
      add(head, el("div", "home-tpl-mini-avatar"), el("div", "home-tpl-mini-line is-strong"));
      add(paper, head, el("div", "home-tpl-mini-line"), el("div", "home-tpl-mini-line"), el("div", "home-tpl-mini-line is-short"));
    } else if (kind === "user") {
      add(
        paper,
        el("div", "home-tpl-mini-title is-accent", entry.name),
        el("div", "home-tpl-mini-line is-strong"),
        el("div", "home-tpl-mini-line"),
        el("div", "home-tpl-mini-line is-short"),
      );
    } else {
      add(paper, el("div", "home-tpl-mini-blank-corner"));
    }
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
