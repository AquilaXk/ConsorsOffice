// ConsorsOffice 코파일럿 액션 단위 도구 레지스트리 및 적용 전 자기 검토(Review) 파이프라인 (PD-534).
// MCP tools/list · tools/call 계약과 호환되는 순수 JSON Schema 기반 정의를 공유해 코파일럿과 외부 MCP 서버가 같은 도구 목록을 쓸 수 있게 한다.

(function (host) {
  "use strict";

  const MAX_SCHEMA_DEPTH = 6;
  const MAX_VALUE_NODES = 4096;
  const MAX_OPERATIONS = 64;
  const MAX_BOARD_COORD = 100000;
  const MAX_PDF_MARKUP_CHARS = 200;
  const MAX_PDF_OVERLAY_CHARS = 100;
  const MAX_TABLE_PATCH_ROWS = 256;
  const MAX_TABLE_PATCH_CELLS = 4096;
  const ALLOWED_NORMALIZERS = new Set([
    "trim_whitespace", "collapse_spaces", "date_iso", "number_clean", "uppercase", "lowercase", "phone_kr",
  ]);
  const PDF_CONTROL_CHAR = /[\u0000-\u001F\u007F-\u009F]/;
  const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const opKind = (op) => String(op?.op || op?.type || op?.kind || "").trim();

  function jsonObjectSchema(properties, required = []) {
    const schema = { type: "object", properties: { ...properties } };
    if (Array.isArray(required) && required.length > 0) schema.required = [...required];
    return schema;
  }

  function isDocItemStructural(item) {
    if (typeof item === "string") {
      return /^<(?:table|ul|ol|h[1-6]|blockquote)\b/i.test(item.trim());
    }
    if (!item || typeof item !== "object") return false;
    if (item.table || Array.isArray(item.rows)) return true;
    if (item.list || Array.isArray(item.items)) return true;
    if (Number.isInteger(item.heading) && item.heading > 0) return true;
    const tag = String(item.kind || item.tag || "").toLowerCase();
    if (tag && tag !== "p" && tag !== "paragraph" && tag !== "text") return true;
    if (item.align !== undefined || item.style !== undefined || item.attrs !== undefined) return true;
    return false;
  }

  function isDocReplaceStructural(op) {
    if (!op || typeof op !== "object") return false;
    if (Array.isArray(op.replacements)) {
      return op.replacements.some((rep) => isDocItemStructural(rep?.text ?? rep));
    }
    const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : [];
    return items.some((item) => isDocItemStructural(item));
  }

  function isSlideUpdateStructural(op) {
    if (!op || typeof op !== "object") return false;
    const hasFormat = op.layout !== undefined || op.transition !== undefined || Array.isArray(op.elements);
    const hasText = op.title !== undefined || op.body !== undefined || op.lower !== undefined || Array.isArray(op.bullets) || op.notes !== undefined;
    return hasFormat && !hasText;
  }

  // The read tool definitions mirror `copilot::schema::shared_read_tool_registry` in the engine.
  // The engine pushes its JSON form through `copilot_tool_registry` and `syncSharedReadTools`
  // replaces these fallback definitions, so the action loop and MCP server share one contract.
  const READ_TOOL_ANNOTATIONS = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

  /** 액션 단위로 분리된 기본 코파일럿 도구 명세. */
  const BUILTIN_TOOL_SPECS = Object.freeze([
    // ---- 읽기(Read) 액션 도구
    {
      name: "read_doc_blocks",
      aliases: ["doc.read_blocks"],
      title: "문서 문단 읽기",
      description: "지정 범위의 문단을 추가로 읽는다.",
      category: "read",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        startIndex: { type: "integer", minimum: 0 },
        endIndex: { type: "integer", minimum: 0 },
      }, ["startIndex", "endIndex"]),
    },
    {
      name: "read_sheet_range",
      aliases: ["sheet.read_range"],
      title: "시트 범위 읽기",
      description: "지정한 셀 범위의 수식과 값을 읽는다.",
      category: "read",
      modules: ["SHEET"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string" },
      }, ["range"]),
    },
    {
      name: "find_sheet_cells",
      aliases: ["sheet.find_cells"],
      title: "시트 셀 검색",
      description: "시트에서 검색어가 들어 있는 셀을 찾는다.",
      category: "read",
      modules: ["SHEET"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        query: { type: "string" },
      }, ["query"]),
    },
    {
      name: "trace_sheet_dependencies",
      aliases: ["sheet.trace_dependencies", "trace_sheet_formula"],
      title: "시트 수식 종속 추적",
      description: "지정 셀의 선행 셀과 종속 셀 및 순환 참조 여부를 추적한다.",
      category: "read_ext",
      modules: ["SHEET"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        cell: { type: "string", minLength: 2 },
        coord: { type: "string", minLength: 2 },
        maxDepth: { type: "integer", minimum: 1, maximum: 16 },
      }),
    },
    {
      name: "search_pdf_pages",
      aliases: ["pdf.search_pages"],
      title: "PDF 페이지 검색",
      description: "PDF 전체 쪽에서 검색어가 있는 쪽과 발췌문을 찾는다.",
      category: "read",
      modules: ["PDF"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        query: { type: "string" },
      }, ["query"]),
    },
    {
      name: "read_base_records",
      aliases: ["base.read_records"],
      title: "데이터베이스 레코드 읽기",
      description: "현재 베이스 테이블의 레코드를 오프셋과 검색어로 추가 조회한다.",
      category: "read",
      modules: ["BASE"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        query: { type: "string" },
      }, ["offset", "limit"]),
    },
    {
      name: "read_slides",
      aliases: ["slide.read"],
      title: "슬라이드 읽기",
      description: "지정한 번호부터 슬라이드의 제목·항목·노트·개체를 모두 읽는다. 문맥에는 활성 슬라이드만 자세히 있다.",
      category: "read",
      modules: ["SLIDE"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        start: { type: "integer", minimum: 0 },
        count: { type: "integer", minimum: 1, maximum: 20 },
      }, ["start", "count"]),
    },
    // ---- HWP 확장 읽기 도구 (엔진 공유 읽기 목록과 분리된 로컬 HWP 브리지 전용)
    {
      name: "read_hwp_outline",
      aliases: ["hwp.read_outline"],
      title: "HWP 문서 개요 읽기",
      description: "HWP 문서의 제목 계층·표 목록·스타일 요약(1.5KB 이하)을 읽는다.",
      category: "read_ext",
      modules: ["HWP"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        maxItems: { type: "integer", minimum: 1, maximum: 512 },
        maxBytes: { type: "integer", minimum: 256, maximum: 32768 },
      }),
    },
    {
      name: "read_hwp_table_rows",
      aliases: ["hwp.read_table_rows"],
      title: "HWP 표 행 읽기",
      description: "HWP 표의 지정 행 범위를 커서 기반으로 안전하게 읽는다.",
      category: "read_ext",
      modules: ["HWP"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        controlIndex: { type: "integer", minimum: 0 },
        startRow: { type: "integer", minimum: 0 },
        rowCount: { type: "integer", minimum: 1, maximum: 256 },
        cursor: { type: "string" },
        maxBytes: { type: "integer", minimum: 256, maximum: 262144 },
      }, ["index"]),
    },
    {
      name: "read_hwp_fields",
      aliases: ["hwp.read_fields"],
      title: "HWP 양식 필드 읽기",
      description: "HWP 문서의 누름틀(CLICK_HERE)과 자리표시자({{key}}) 목록·현재 값을 읽는다.",
      category: "read_ext",
      modules: ["HWP"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        maxFields: { type: "integer", minimum: 1, maximum: 256 },
      }),
    },
    {
      name: "verify_doc_numbers",
      aliases: ["doc.verify_numbers"],
      title: "문서 본문·표 수치 교차검증",
      description: "문서 본문 수치와 표 합계·소계 간 일치 여부를 결정적으로 교차검증한다.",
      category: "read_ext",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        startIndex: { type: "integer", minimum: 0 },
        endIndex: { type: "integer", minimum: 0 },
        tableIndex: { type: "integer", minimum: 0 },
      }),
    },
    {
      name: "trace_sheet_precedents",
      aliases: ["sheet.trace_precedents"],
      title: "시트 수식 참조 추적",
      description: "지정 셀의 수식 선행 참조·종속 셀·교차 시트 참조를 추적한다.",
      category: "read_ext",
      modules: ["SHEET"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        cell: { type: "string", minLength: 1 },
        maxDepth: { type: "integer", minimum: 1, maximum: 5 },
      }, ["cell"]),
    },
    {
      name: "detect_sheet_anomalies",
      aliases: ["sheet.detect_anomalies"],
      title: "시트 데이터 이상 탐지",
      description: "지정 범위에서 중복 행·키, 공백·서식 불일치, 통계적 수치 이상치(IQR/Z-score)를 탐지한다.",
      category: "read_ext",
      modules: ["SHEET"],
      structural: false,
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string", minLength: 1 },
        keyColumn: { type: "string" },
        method: { type: "string" },
      }, ["range"]),
    },
    // ---- 편집(Edit) 액션 도구
    {
      name: "doc.replace_span",
      aliases: ["replace_span"],
      title: "문단 부분 텍스트 교체",
      description: "지정한 문단에서 일치하는 문구를 새 텍스트로 교체합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        search: { type: "string", minLength: 1 },
        replace: { type: "string" },
      }, ["index", "search", "replace"]),
    },
    {
      name: "doc.suggest_redline",
      aliases: ["suggest_redline"],
      title: "문단 변경 추적 제안",
      description: "지정한 문단에서 일치하는 문구를 변경 추적(삭제/삽입)과 선택 메모로 제안합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        paragraphIndex: { type: "integer", minimum: 0 },
        index: { type: "integer", minimum: 0 },
        targetSpan: { type: "string", minLength: 1 },
        replacement: { type: "string" },
        rationaleComment: { type: "string" },
        author: { type: "string" },
      }, ["targetSpan", "replacement"]),
    },
    {
      name: "doc.add_comment",
      aliases: ["add_comment"],
      title: "문단 검토 메모 추가",
      description: "지정한 문단의 일치 구간에 검토 메모를 추가합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        paragraphIndex: { type: "integer", minimum: 0 },
        index: { type: "integer", minimum: 0 },
        targetSpan: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1 },
        author: { type: "string" },
      }, ["targetSpan", "text"]),
    },
    {
      name: "hwp.fill_template_fields",
      aliases: ["fill_template_fields"],
      title: "HWP 공문서 양식 필드 채우기",
      description: "HWP/HWPX 문서의 누름틀(CLICK_HERE) 및 자리표시자 필드를 일괄 채웁니다.",
      category: "edit",
      modules: ["HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        fields: { type: "array" },
      }, ["fields"]),
    },
    {
      name: "doc.replace_paragraphs",
      aliases: ["replace_paragraphs"],
      title: "문단 교체",
      description: "문단 번호 목록 또는 범위를 새 문단·블록으로 교체합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: isDocReplaceStructural,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        replacements: { type: "array" },
        startIndex: { type: "integer", minimum: 0 },
        endIndex: { type: "integer", minimum: 0 },
        blocks: { type: "array" },
        paragraphs: { type: "array" },
        text: { type: "string" },
      }),
    },
    {
      name: "doc.append",
      aliases: ["append"],
      title: "문단 추가",
      description: "문서 끝에 새 문단 또는 블록을 추가합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: (op) => {
        const items = Array.isArray(op?.blocks) ? op.blocks : Array.isArray(op?.paragraphs) ? op.paragraphs : [];
        return items.some((item) => isDocItemStructural(item));
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        blocks: { type: "array" },
        paragraphs: { type: "array" },
        text: { type: "string" },
      }),
    },
    {
      name: "doc.format_span",
      aliases: ["format_span"],
      title: "문단 글자 서식",
      description: "문서 또는 HWP 문단의 지정 구간 또는 검색한 구간에 글자 서식을 적용합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        search: { type: "string", minLength: 1 },
        occurrence: { type: "integer", minimum: 0 },
        start: { type: "integer", minimum: 0 },
        end: { type: "integer", minimum: 0 },
        format: { type: "object" },
      }, ["index", "format"]),
    },
    {
      name: "doc.format_paragraph",
      aliases: ["format_paragraph"],
      title: "문단 서식",
      description: "문서 또는 HWP 문단의 정렬·단락·줄 간격 서식을 적용합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        format: { type: "object" },
      }, ["index", "format"]),
    },
    {
      name: "doc.table",
      aliases: ["table"],
      title: "HWP 표 편집",
      description: "HWP 문서에 표를 만들거나 셀 내용·서식·줄·칸·병합을 편집합니다.",
      category: "edit",
      modules: ["HWP"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        action: { type: "string", minLength: 1 },
        index: { type: "integer", minimum: 0 },
        controlIndex: { type: "integer", minimum: 0 },
        row: { type: "integer", minimum: 0 },
        col: { type: "integer", minimum: 0 },
        cellIndex: { type: "integer", minimum: 0 },
        rows: { type: "integer", minimum: 1 },
        cols: { type: "integer", minimum: 1 },
        cells: { type: "array", items: { type: "array", items: { type: "string" } } },
        text: { type: "string" },
        paragraphs: { type: "array", items: { type: "string" } },
        headerRow: { type: "boolean" },
        inline: { type: "boolean" },
        below: { type: "boolean" },
        right: { type: "boolean" },
        startRow: { type: "integer", minimum: 0 },
        startCol: { type: "integer", minimum: 0 },
        endRow: { type: "integer", minimum: 0 },
        endCol: { type: "integer", minimum: 0 },
        format: { type: "object" },
        paragraphFormat: { type: "object" },
      }, ["action", "index"]),
    },
    {
      name: "doc.table_patch_rows",
      aliases: ["table_patch_rows"],
      title: "표 행 일괄 수정",
      description: "문서 또는 HWP 표의 지정 시작 행부터 여러 행을 다중 쪽 레이아웃을 보존하며 원자적으로 수정합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        controlIndex: { type: "integer", minimum: 0 },
        startRow: { type: "integer", minimum: 0 },
        rows: { type: "array", items: { type: "array", items: { type: "string" } } },
        preserveLayout: { type: "boolean" },
      }, ["index", "rows"]),
    },
    {
      name: "doc.insert_below",
      title: "문단 아래에 삽입",
      description: "기존 문단을 유지한 채 바로 아래에 새 문단을 삽입합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: (op) => Array.isArray(op?.inserts) && op.inserts.some((ins) => isDocItemStructural(ins?.text ?? ins?.block ?? ins)),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ inserts: { type: "array" } }, ["inserts"]),
    },
    {
      name: "doc.scrub_pii",
      title: "개인정보 가리기",
      description: "문서 내 개인정보 패턴을 가립니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({ categories: { type: "array" } }),
    },
    {
      name: "doc.update_header_footer",
      title: "문서 머리글·바닥글 수정",
      description: "문서 또는 HWP의 머리글이나 바닥글 텍스트를 수정합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        part: { type: "string" },
        target: { type: "string" },
        text: { type: "string" },
      }, ["text"]),
    },
    {
      name: "doc.add_footnote",
      title: "문서 각주 추가",
      description: "지정 문단에 각주를 추가합니다.",
      category: "edit",
      modules: ["DOC", "HWP"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        paragraphIndex: { type: "integer", minimum: 0 },
        text: { type: "string", minLength: 1 },
      }, ["text"]),
    },
    {
      name: "sheet.write",
      title: "시트 셀 쓰기",
      description: "스프레드시트 셀에 값 또는 수식을 기록합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        cells: { type: "array" },
      }, ["cells"]),
    },
    {
      name: "sheet.format",
      title: "시트 서식 적용",
      description: "셀 범위의 글꼴·채우기·표시 형식 등 서식을 변경합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string" },
      }),
    },
    {
      name: "sheet.chart",
      title: "시트 차트 추가",
      description: "선택 데이터 범위로 차트를 생성합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string" },
        dataRange: { type: "string" },
        chartType: { type: "string" },
      }),
    },
    {
      name: "sheet.structure",
      title: "시트 행·열 구조 변경",
      description: "행·열 삽입/삭제 또는 틀 고정을 수행합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        action: { type: "string" },
      }, ["action"]),
    },
    {
      name: "sheet.table",
      title: "시트 표 설정",
      description: "셀 범위를 구조화된 표로 변환하거나 요약 행을 설정합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ sheet: { type: "string" }, range: { type: "string" } }),
    },
    {
      name: "sheet.pivot",
      title: "시트 피벗 테이블",
      description: "원본 셀 범위를 집계해 피벗 테이블을 생성합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        sourceRange: { type: "string" },
        destSheet: { type: "string" },
        destCell: { type: "string" },
        rowField: { type: "string" },
        colField: { type: "string" },
        valueField: { type: "string" },
        agg: { type: "string" },
      }),
    },
    {
      name: "sheet.cond_format",
      title: "조건부 서식",
      description: "셀 범위에 조건부 서식 규칙을 추가합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ sheet: { type: "string" }, range: { type: "string" } }),
    },
    {
      name: "sheet.sort_filter",
      title: "시트 정렬·필터",
      description: "범위를 정렬하거나 필터를 적용합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ sheet: { type: "string" }, range: { type: "string" } }),
    },
    {
      name: "sheet.note",
      title: "시트 메모 설정",
      description: "지정 셀에 메모를 추가하거나 수정합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        coord: { type: "string" },
        cell: { type: "string" },
        text: { type: "string" },
      }),
    },
    {
      name: "sheet.apply_range_formula",
      title: "시트 범위 수식 일괄 적용",
      description: "지정 범위 전체에 상대 참조를 자동 보정해 수식을 결정적으로 적용합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string", minLength: 1 },
        formula: { type: "string", minLength: 2 },
      }, ["range", "formula"]),
    },
    {
      name: "sheet.normalize_column",
      title: "시트 열 값 정규화",
      description: "지정 열 범위의 공백·날짜·숫자·대소문자·전화번호 형식을 결정적으로 정규화합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string", minLength: 1 },
        normalizer: { type: "string", minLength: 1 },
        locale: { type: "string" },
        targetUnit: { type: "string" },
      }, ["range", "normalizer"]),
    },
    {
      name: "sheet.unmerge_fill",
      title: "시트 병합 해제 후 채우기",
      description: "지정 범위의 병합된 셀을 해제하고 좌상단 값으로 빈 셀을 채웁니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string", minLength: 1 },
      }, ["range"]),
    },
    {
      name: "sheet.merge_by_schema",
      title: "시트 스키마 기준 병합",
      description: "여러 시트의 열 머리글과 별칭을 맞춰 대상 시트로 결정적으로 병합합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sourceSheets: { type: "array", items: { type: "string" } },
        targetSheet: { type: "string", minLength: 1 },
        headerAliases: { type: "object" },
        deduplicateBy: { type: "string" },
        includeSourceCol: { type: "boolean" },
      }, ["sourceSheets", "targetSheet"]),
    },
    {
      name: "sheet.add_sheet",
      title: "시트 추가",
      description: "새 워크시트를 추가합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        name: { type: "string", minLength: 1 },
      }, ["name"]),
    },
    {
      name: "sheet.delete_sheet",
      title: "시트 삭제",
      description: "지정한 워크시트를 삭제합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string", minLength: 1 },
      }, ["sheet"]),
    },
    {
      name: "sheet.rename_sheet",
      title: "시트 이름 바꾸기",
      description: "기존 워크시트의 이름을 바꿉니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string", minLength: 1 },
        newName: { type: "string", minLength: 1 },
      }, ["sheet", "newName"]),
    },
    {
      name: "sheet.define_named_range",
      title: "시트 이름 정의",
      description: "지정 셀 범위에 수식 참조용 이름을 정의합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        name: { type: "string", minLength: 1 },
        range: { type: "string", minLength: 1 },
      }, ["name", "range"]),
    },
    {
      name: "sheet.set_validation",
      title: "시트 데이터 유효성 검사",
      description: "지정 셀 범위에 목록·숫자·날짜 등 데이터 유효성 규칙을 설정합니다.",
      category: "edit",
      modules: ["SHEET"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        sheet: { type: "string" },
        range: { type: "string", minLength: 1 },
        validationType: { type: "string", minLength: 1 },
        ruleType: { type: "string", minLength: 1 },
        values: { type: "array" },
        min: { type: "string" },
        max: { type: "string" },
      }, ["range"]),
    },
    {
      name: "slide.add",
      title: "슬라이드 추가",
      description: "새 슬라이드를 생성하고 제목·본문·요소를 배치합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        title: { type: "string" },
        body: { type: "string" },
        bullets: { type: "array" },
        layout: { type: "string" },
        elements: { type: "array" },
      }),
    },
    {
      name: "slide.update",
      title: "슬라이드 수정",
      description: "기존 슬라이드의 제목·본문·레이아웃·전환·요소를 수정합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: isSlideUpdateStructural,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        slideIndex: { type: "integer", minimum: 0 },
        title: { type: "string" },
        body: { type: "string" },
        lower: { type: "string" },
        bullets: { type: "array" },
        notes: { type: "string" },
        layout: { type: "string" },
        transition: { type: "string" },
        elements: { type: "array" },
      }),
    },
    {
      name: "slide.add_element",
      title: "슬라이드 개체 배치",
      description: "슬라이드 캔버스에 텍스트 상자·도형·차트·그림을 배치합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        element: { type: "object" },
      }),
    },
    {
      name: "slide.delete",
      title: "슬라이드 삭제",
      description: "지정한 슬라이드를 삭제합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
      }, ["index"]),
    },
    {
      name: "slide.reorder",
      title: "슬라이드 순서 이동",
      description: "슬라이드의 순서를 지정한 위치로 옮깁니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        fromIndex: { type: "integer", minimum: 0 },
        toIndex: { type: "integer", minimum: 0 },
      }, ["fromIndex", "toIndex"]),
    },
    {
      name: "slide.update_element",
      title: "슬라이드 개체 수정",
      description: "슬라이드의 기존 개체 텍스트나 위치·크기를 수정합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        elementId: { type: "string", minLength: 1 },
        text: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        w: { type: "number" },
        h: { type: "number" },
      }, ["index", "elementId"]),
    },
    {
      name: "slide.delete_element",
      title: "슬라이드 개체 삭제",
      description: "슬라이드에서 지정한 개체를 삭제합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        elementId: { type: "string", minLength: 1 },
      }, ["index", "elementId"]),
    },
    {
      name: "slide.update_table_cell",
      title: "슬라이드 표 셀 수정",
      description: "슬라이드 표 개체의 지정 행·열 셀 텍스트를 수정합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        elementId: { type: "string", minLength: 1 },
        row: { type: "integer", minimum: 0 },
        col: { type: "integer", minimum: 0 },
        text: { type: "string" },
      }, ["index", "elementId", "row", "col", "text"]),
    },
    {
      name: "slide.set_theme_background",
      title: "슬라이드 테마 배경 설정",
      description: "슬라이드의 테마 또는 배경색을 설정합니다.",
      category: "edit",
      modules: ["SLIDE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        index: { type: "integer", minimum: 0 },
        theme: { type: "string" },
        backgroundColor: { type: "string" },
      }),
    },
    {
      name: "base.add_field",
      title: "데이터베이스 필드 추가",
      description: "활성 테이블에 새 열(필드)을 추가합니다.",
      category: "edit",
      modules: ["BASE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ name: { type: "string", minLength: 1 }, fieldType: { type: "string" } }, ["name"]),
    },
    {
      name: "base.add_records",
      title: "데이터베이스 레코드 추가",
      description: "활성 테이블에 새 레코드 행을 추가합니다.",
      category: "edit",
      modules: ["BASE"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ records: { type: "array" } }, ["records"]),
    },
    {
      name: "base.update_records",
      title: "데이터베이스 레코드 수정",
      description: "기존 레코드 행의 필드 값을 수정합니다.",
      category: "edit",
      modules: ["BASE"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({ updates: { type: "array" } }, ["updates"]),
    },
    {
      name: "base.delete_records",
      title: "데이터베이스 레코드 삭제",
      description: "지정한 행 인덱스의 레코드를 삭제합니다(최대 1,000행).",
      category: "edit",
      modules: ["BASE"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        table: { type: "string" },
        rowIndices: { type: "array", items: { type: "integer", minimum: 0 } },
      }, ["rowIndices"]),
    },
    {
      name: "base.set_view",
      title: "데이터베이스 보기 설정",
      description: "데이터베이스의 보기 방식·필터·정렬·그룹화를 설정합니다.",
      category: "edit",
      modules: ["BASE"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        view: { type: "string" },
        filterField: { type: "string" },
        filterOp: { type: "string" },
        filterValue: { type: "string" },
        sortField: { type: "string" },
        sortDir: { type: "string" },
        groupField: { type: "string" },
      }),
    },
    {
      name: "board.add_graph",
      title: "보드 도형·연결선 배치",
      description: "보드 공간 캔버스에 도형 노드와 연결선 그래프를 배치합니다.",
      category: "edit",
      modules: ["BOARD"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        nodes: { type: "array" },
        edges: { type: "array" },
      }, ["nodes"]),
    },
    {
      name: "board.update_node",
      title: "보드 노드 수정",
      description: "보드 캔버스의 기존 노드 텍스트·좌표·크기를 수정합니다.",
      category: "edit",
      modules: ["BOARD"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        nodeId: { type: "string", minLength: 1 },
        text: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        w: { type: "number" },
        h: { type: "number" },
      }, ["nodeId"]),
    },
    {
      name: "board.delete_node",
      title: "보드 노드 삭제",
      description: "보드 캔버스의 노드와 연결된 연결선을 삭제합니다.",
      category: "edit",
      modules: ["BOARD"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        nodeId: { type: "string", minLength: 1 },
      }, ["nodeId"]),
    },
    {
      name: "pdf.markup",
      title: "PDF 형광펜·밑줄 주석",
      description: "PDF 문구에 형광펜 또는 밑줄 주석을 설정합니다. 빈 문구는 주석을 지웁니다.",
      category: "edit",
      modules: ["PDF"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        text: { type: "string" },
        style: { type: "string" },
        color: { type: "string" },
      }, ["text"]),
    },
    {
      name: "pdf.stamp",
      title: "PDF 결재 스탬프",
      description: "PDF 첫 쪽 결재 스탬프 문구를 설정합니다. 빈 문구는 스탬프를 지웁니다.",
      category: "edit",
      modules: ["PDF"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({ text: { type: "string" } }, ["text"]),
    },
    {
      name: "pdf.watermark",
      title: "PDF 워터마크",
      description: "PDF 모든 쪽 워터마크 문구를 설정합니다. 빈 문구는 워터마크를 지웁니다.",
      category: "edit",
      modules: ["PDF"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({ text: { type: "string" } }, ["text"]),
    },
    {
      name: "pdf.rotate",
      title: "PDF 페이지 회전",
      description: "PDF 모든 쪽을 지정한 각도만큼 회전합니다(90의 배수).",
      category: "edit",
      modules: ["PDF"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({ degrees: { type: "integer" } }, ["degrees"]),
    },
    {
      name: "pdf.redact_region",
      title: "PDF 영역 영구 가리기",
      description: "PDF 지정 쪽의 사각형 영역 텍스트를 영구 가립니다.",
      category: "edit",
      modules: ["PDF"],
      structural: true,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        page: { type: "integer", minimum: 1 },
        x: { type: "number" },
        y: { type: "number" },
        width: { type: "number" },
        height: { type: "number" },
        w: { type: "number" },
        h: { type: "number" },
        verifyZeroResidual: { type: "boolean" },
        text: { type: "string" },
      }, ["page"]),
    },
    {
      name: "pdf.fill_form_field",
      title: "PDF 양식 필드 채우기",
      description: "PDF 양식 필드에 값을 채웁니다.",
      category: "edit",
      modules: ["PDF"],
      structural: false,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        fieldName: { type: "string", minLength: 1 },
        value: { type: "string" },
      }, ["fieldName", "value"]),
    },
    // ---- 자기 검토(Review) 액션 도구
    {
      name: "copilot.review_edits",
      aliases: ["review_proposed_edits"],
      title: "변경 사항 자체 검토",
      description: "편집 연산을 적용하기 전에 스키마·좌표·범위·레이아웃·수식 오류를 자체 검토합니다.",
      category: "review",
      modules: ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"],
      structural: false,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: jsonObjectSchema({
        module: { type: "string", minLength: 1 },
        operations: { type: "array" },
      }, ["module", "operations"]),
    },
  ]);

  function checkValueBounds(value, fieldPath, errors, depth, seen, budget) {
    if (value === null || typeof value !== "object") return;
    if (depth > MAX_SCHEMA_DEPTH) {
      errors.push(`${fieldPath}: 중첩 깊이가 상한(${MAX_SCHEMA_DEPTH})을 초과했습니다.`);
      return;
    }
    if (seen.has(value)) {
      errors.push(`${fieldPath}: 순환 참조가 포함된 입력은 허용되지 않습니다.`);
      return;
    }
    budget.nodes += 1;
    if (budget.nodes > MAX_VALUE_NODES) {
      if (!budget.overflowed) {
        budget.overflowed = true;
        errors.push(`${fieldPath}: 입력 항목 수가 허용 상한(${MAX_VALUE_NODES})을 초과했습니다.`);
      }
      return;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length && !budget.overflowed; i += 1) {
        checkValueBounds(value[i], `${fieldPath}[${i}]`, errors, depth + 1, seen, budget);
      }
    } else {
      for (const [k, v] of Object.entries(value)) {
        if (budget.overflowed) break;
        checkValueBounds(v, `${fieldPath}.${k}`, errors, depth + 1, seen, budget);
      }
    }
    seen.delete(value);
  }

  function checkPrimitive(value, schema, fieldPath, errors, depth) {
    if (depth > MAX_SCHEMA_DEPTH) {
      errors.push(`${fieldPath}: 중첩 깊이가 상한(${MAX_SCHEMA_DEPTH})을 초과했습니다.`);
      return;
    }
    const expected = schema?.type;
    if (!expected) return;
    if (expected === "integer") {
      if (!Number.isInteger(value)) {
        errors.push(`${fieldPath}: 정수여야 합니다.`);
        return;
      }
      if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${fieldPath}: 최솟값(${schema.minimum}) 미만입니다.`);
      if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${fieldPath}: 최댓값(${schema.maximum}) 초과입니다.`);
      return;
    }
    if (expected === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`${fieldPath}: 유한한 숫자여야 합니다.`);
      }
      return;
    }
    if (expected === "string") {
      if (typeof value !== "string") {
        errors.push(`${fieldPath}: 문자열이어야 합니다.`);
        return;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push(`${fieldPath}: 비어 있을 수 없습니다.`);
      }
      return;
    }
    if (expected === "boolean") {
      if (typeof value !== "boolean") errors.push(`${fieldPath}: 불리언이어야 합니다.`);
      return;
    }
    if (expected === "array") {
      if (!Array.isArray(value)) {
        errors.push(`${fieldPath}: 배열이어야 합니다.`);
        return;
      }
      if (schema.items && typeof schema.items === "object") {
        for (let i = 0; i < value.length; i += 1) {
          checkPrimitive(value[i], schema.items, `${fieldPath}[${i}]`, errors, depth + 1);
        }
      }
      return;
    }
    if (expected === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        errors.push(`${fieldPath}: 객체여야 합니다.`);
        return;
      }
      if (schema.properties && typeof schema.properties === "object") {
        for (const [subKey, subSchema] of Object.entries(schema.properties)) {
          if (value[subKey] === undefined || value[subKey] === null) continue;
          checkPrimitive(value[subKey], subSchema, `${fieldPath}.${subKey}`, errors, depth + 1);
        }
      }
    }
  }

  function validateAgainstSchema(schema, args) {
    const errors = [];
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return { ok: false, errors: ["인자는 JSON 객체여야 합니다."] };
    }
    const seen = new Set();
    const budget = { nodes: 0, overflowed: false };
    checkValueBounds(args, "$", errors, 0, seen, budget);
    if (errors.length > 0) return { ok: false, errors };

    const required = Array.isArray(schema?.required) ? schema.required : [];
    for (const key of required) {
      if (args[key] === undefined || args[key] === null) {
        errors.push(`필수 필드 '${key}'가 누락되었습니다.`);
      }
    }
    const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [key, propSchema] of Object.entries(props)) {
      if (args[key] === undefined || args[key] === null) continue;
      checkPrimitive(args[key], propSchema, key, errors, 1);
    }
    return { ok: errors.length === 0, errors };
  }

  function checkDomainSanity(mod, op, index) {
    const issues = [];
    const kind = opKind(op);
    if (kind === "board.add_graph") {
      const nodes = Array.isArray(op.nodes) ? op.nodes : [];
      if (nodes.length === 0) issues.push(`연산 #${index + 1}(board.add_graph): 배치할 노드가 비어 있습니다.`);
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!n || typeof n !== "object") {
          issues.push(`연산 #${index + 1}(board.add_graph): 노드 #${i + 1}이 객체가 아닙니다.`);
          continue;
        }
        for (const axis of ["x", "y"]) {
          if (n[axis] !== undefined && (!Number.isFinite(Number(n[axis])) || Math.abs(Number(n[axis])) > MAX_BOARD_COORD)) {
            issues.push(`연산 #${index + 1}(board.add_graph): 노드 #${i + 1}의 ${axis} 좌표가 허용 범위를 벗어났습니다.`);
          }
        }
      }
    } else if (kind === "base.add_records") {
      if (!Array.isArray(op.records) || op.records.length === 0) {
        issues.push(`연산 #${index + 1}(base.add_records): 추가할 레코드가 비어 있습니다.`);
      }
    } else if (kind === "base.update_records") {
      if (!Array.isArray(op.updates) || op.updates.length === 0) {
        issues.push(`연산 #${index + 1}(base.update_records): 수정할 레코드 목록이 비어 있습니다.`);
      }
    } else if (kind === "base.delete_records") {
      if (!Array.isArray(op.rowIndices) || op.rowIndices.length === 0 || op.rowIndices.length > 1000) {
        issues.push(`연산 #${index + 1}(base.delete_records): rowIndices는 1~1,000개여야 합니다.`);
      }
    } else if (kind === "board.update_node") {
      if (!String(op.nodeId || "").trim()) {
        issues.push(`연산 #${index + 1}(board.update_node): nodeId가 비어 있습니다.`);
      }
      for (const axis of ["x", "y"]) {
        if (op[axis] !== undefined && (!Number.isFinite(Number(op[axis])) || Math.abs(Number(op[axis])) > MAX_BOARD_COORD)) {
          issues.push(`연산 #${index + 1}(board.update_node): ${axis} 좌표가 허용 범위를 벗어났습니다.`);
        }
      }
    } else if (kind === "board.delete_node") {
      if (!String(op.nodeId || "").trim()) {
        issues.push(`연산 #${index + 1}(board.delete_node): nodeId가 비어 있습니다.`);
      }
    } else if (kind === "sheet.add_sheet") {
      const name = String(op.name || "").trim();
      if (!name || /[:\\/?*\[\]]/.test(name) || name.length > 31) {
        issues.push(`연산 #${index + 1}(sheet.add_sheet): 시트 이름이 올바르지 않습니다.`);
      }
    } else if (kind === "sheet.delete_sheet") {
      if (!String(op.sheet || "").trim()) {
        issues.push(`연산 #${index + 1}(sheet.delete_sheet): 삭제할 시트 이름이 비어 있습니다.`);
      }
    } else if (kind === "sheet.rename_sheet") {
      const src = String(op.sheet || "").trim();
      const dst = String(op.newName || "").trim();
      if (!src || !dst || /[:\\/?*\[\]]/.test(dst) || dst.length > 31) {
        issues.push(`연산 #${index + 1}(sheet.rename_sheet): 시트 이름 변경 인자가 올바르지 않습니다.`);
      }
    } else if (kind === "slide.update_element") {
      if (!String(op.elementId || "").trim()) {
        issues.push(`연산 #${index + 1}(slide.update_element): elementId가 비어 있습니다.`);
      }
    } else if (kind === "sheet.write") {
      if (!Array.isArray(op.cells) || op.cells.length === 0) {
        issues.push(`연산 #${index + 1}(sheet.write): 기록할 셀 목록이 비어 있습니다.`);
      }
    } else if (kind === "sheet.note") {
      if (!String(op.coord || op.cell || "").trim()) {
        issues.push(`연산 #${index + 1}(sheet.note): 대상 셀 좌표(coord 또는 cell)가 비어 있습니다.`);
      }
    } else if (kind === "sheet.apply_range_formula") {
      const range = String(op.range || "").trim();
      const formula = String(op.formula || "").trim();
      if (!range) issues.push(`연산 #${index + 1}(sheet.apply_range_formula): 대상 범위(range)가 비어 있습니다.`);
      if (!formula.startsWith("=") || formula.length < 2) {
        issues.push(`연산 #${index + 1}(sheet.apply_range_formula): 수식(formula)은 '='로 시작해야 합니다.`);
      }
    } else if (kind === "sheet.normalize_column") {
      if (!String(op.range || "").trim()) {
        issues.push(`연산 #${index + 1}(sheet.normalize_column): 대상 범위(range)가 비어 있습니다.`);
      }
      if (!ALLOWED_NORMALIZERS.has(String(op.normalizer || "").trim())) {
        issues.push(`연산 #${index + 1}(sheet.normalize_column): 지원하지 않는 정규화 규칙입니다(${String(op.normalizer || "")}).`);
      }
    } else if (kind === "sheet.unmerge_fill") {
      if (!String(op.range || "").trim()) {
        issues.push(`연산 #${index + 1}(sheet.unmerge_fill): 대상 범위(range)가 비어 있습니다.`);
      }
    } else if (kind === "sheet.merge_by_schema") {
      const src = Array.isArray(op.sourceSheets) ? op.sourceSheets : [];
      if (src.length === 0 || src.length > 32) {
        issues.push(`연산 #${index + 1}(sheet.merge_by_schema): sourceSheets는 1~32개여야 합니다.`);
      }
      const target = String(op.targetSheet || "").trim();
      if (!target || /[:\\/?*\[\]]/.test(target) || target.length > 31) {
        issues.push(`연산 #${index + 1}(sheet.merge_by_schema): 대상 시트 이름(targetSheet)이 올바르지 않습니다.`);
      }
    } else if (kind === "doc.table_patch_rows") {
      const rows = Array.isArray(op.rows) ? op.rows : [];
      if (rows.length === 0 || rows.length > MAX_TABLE_PATCH_ROWS) {
        issues.push(`연산 #${index + 1}(doc.table_patch_rows): rows는 1~${MAX_TABLE_PATCH_ROWS}행이어야 합니다.`);
      }
      let totalCells = 0;
      for (let r = 0; r < rows.length; r += 1) {
        if (!Array.isArray(rows[r]) || rows[r].length === 0) {
          issues.push(`연산 #${index + 1}(doc.table_patch_rows): ${r + 1}번째 행이 비어 있습니다.`);
          break;
        }
        totalCells += rows[r].length;
        if (totalCells > MAX_TABLE_PATCH_CELLS) {
          issues.push(`연산 #${index + 1}(doc.table_patch_rows): 총 셀 수가 상한(${MAX_TABLE_PATCH_CELLS})을 초과했습니다.`);
          break;
        }
      }
    } else if (kind === "slide.add_element") {
      const hasNested = op.element && typeof op.element === "object" && !Array.isArray(op.element);
      const elKind = hasNested
        ? String(op.element.kind || "").trim()
        : (op.kind && op.kind !== "slide.add_element" ? String(op.kind).trim() : "");
      if (!elKind) {
        issues.push(`연산 #${index + 1}(slide.add_element): 요소 종류(kind)가 비어 있습니다.`);
      }
    } else if (kind === "doc.replace_span") {
      if (!String(op.search ?? "").trim()) {
        issues.push(`연산 #${index + 1}(doc.replace_span): 검색 대상 문자열(search)이 비어 있습니다.`);
      }
    } else if (kind === "doc.suggest_redline") {
      if (!String(op.targetSpan ?? "").trim()) {
        issues.push(`연산 #${index + 1}(doc.suggest_redline): 대상 문구(targetSpan)가 비어 있습니다.`);
      }
    } else if (kind === "doc.add_comment") {
      if (!String(op.targetSpan ?? "").trim() || !String(op.text ?? "").trim()) {
        issues.push(`연산 #${index + 1}(doc.add_comment): 대상 문구(targetSpan)와 메모(text)가 필요합니다.`);
      }
    } else if (kind === "hwp.fill_template_fields") {
      const rawFields = Array.isArray(op.fields)
        ? op.fields
        : (op.fields && typeof op.fields === "object"
          ? Object.entries(op.fields).map(([name, value]) => ({ name, value }))
          : []);
      if (rawFields.length === 0 || rawFields.length > 128) {
        issues.push(`연산 #${index + 1}(hwp.fill_template_fields): fields는 1~128개여야 합니다.`);
      } else {
        const seenKeys = new Set();
        let totalBytes = 0;
        const utf8Len = host.__CONSORSOFFICE_COPILOT_TEXT__?.utf8ByteLength
          || ((s) => String(s ?? "").length * 3);
        for (let fIdx = 0; fIdx < rawFields.length; fIdx += 1) {
          const item = rawFields[fIdx];
          const key = String(item?.name ?? item?.field ?? item?.key ?? "").trim();
          const val = String(item?.value ?? item?.text ?? "");
          if (!key || utf8Len(key) > 128 || PDF_CONTROL_CHAR.test(key)) {
            issues.push(`연산 #${index + 1}(hwp.fill_template_fields): 필드 #${fIdx + 1} 키가 올바르지 않습니다.`);
            break;
          }
          if (seenKeys.has(key)) {
            issues.push(`연산 #${index + 1}(hwp.fill_template_fields): 중복된 필드 키 '${key}'가 있습니다.`);
            break;
          }
          seenKeys.add(key);
          const valBytes = utf8Len(val);
          if (valBytes > 8192) {
            issues.push(`연산 #${index + 1}(hwp.fill_template_fields): 필드 '${key}' 값이 8KiB를 초과했습니다.`);
            break;
          }
          totalBytes += utf8Len(key) + valBytes;
          if (totalBytes > 128 * 1024) {
            issues.push(`연산 #${index + 1}(hwp.fill_template_fields): 전체 필드 크기가 128KiB를 초과했습니다.`);
            break;
          }
        }
      }
    } else if (kind === "doc.insert_below") {
      if (!Array.isArray(op.inserts) || op.inserts.length === 0) {
        issues.push(`연산 #${index + 1}(doc.insert_below): 삽입할 문단 목록이 비어 있습니다.`);
      }
    } else if (kind === "doc.replace_paragraphs") {
      const hasReps = Array.isArray(op.replacements) && op.replacements.length > 0;
      const hasBlocks = (Array.isArray(op.blocks) && op.blocks.length > 0) || (Array.isArray(op.paragraphs) && op.paragraphs.length > 0) || op.text !== undefined;
      if (!hasReps && !hasBlocks) {
        issues.push(`연산 #${index + 1}(doc.replace_paragraphs): 교체할 문단 내용이 비어 있습니다.`);
      }
      if (Number.isInteger(op.startIndex) && Number.isInteger(op.endIndex) && op.startIndex > op.endIndex) {
        issues.push(`연산 #${index + 1}(doc.replace_paragraphs): startIndex(${op.startIndex})가 endIndex(${op.endIndex})보다 큽니다.`);
      }
    } else if (kind === "pdf.markup") {
      if (typeof op.text !== "string") {
        issues.push(`연산 #${index + 1}(pdf.markup): text가 문자열이어야 합니다.`);
      } else {
        const text = op.text.trim();
        if (Array.from(text).length > MAX_PDF_MARKUP_CHARS || PDF_CONTROL_CHAR.test(text)) {
          issues.push(`연산 #${index + 1}(pdf.markup): 문구는 줄바꿈 없이 200자 이내여야 합니다.`);
        }
      }
      if (op.style !== undefined && op.style !== null && op.style !== "") {
        if (typeof op.style !== "string" || !["highlight", "underline"].includes(op.style.trim())) {
          issues.push(`연산 #${index + 1}(pdf.markup): 지원하지 않는 주석 종류입니다.`);
        }
      }
      if (op.color !== undefined && op.color !== null && op.color !== "") {
        if (typeof op.color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(op.color.trim())) {
          issues.push(`연산 #${index + 1}(pdf.markup): 색상은 #RRGGBB 형식이어야 합니다.`);
        }
      }
    } else if (kind === "pdf.stamp" || kind === "pdf.watermark") {
      if (typeof op.text !== "string") {
        issues.push(`연산 #${index + 1}(${kind}): text가 문자열이어야 합니다.`);
      } else {
        const text = op.text.trim();
        if (Array.from(text).length > MAX_PDF_OVERLAY_CHARS || PDF_CONTROL_CHAR.test(text)) {
          issues.push(`연산 #${index + 1}(${kind}): 문구는 줄바꿈 없이 100자 이내여야 합니다.`);
        }
      }
    } else if (kind === "pdf.rotate") {
      if (!Number.isInteger(op.degrees) || op.degrees === 0 || op.degrees % 90 !== 0 || Math.abs(op.degrees) > 360) {
        issues.push(`연산 #${index + 1}(pdf.rotate): 회전 각도는 0이 아닌 90의 배수여야 합니다.`);
      }
    }
    return issues;
  }

  function createToolRegistry() {
    const tools = new Map();
    const aliases = new Map();

    function registerTool(spec) {
      if (!spec || typeof spec !== "object" || !String(spec.name || "").trim()) {
        throw new Error("도구 명세에 유효한 name이 필요합니다.");
      }
      const name = String(spec.name).trim();
      const entry = {
        name,
        aliases: Array.isArray(spec.aliases) ? spec.aliases.map((a) => String(a).trim()).filter(Boolean) : [],
        title: String(spec.title || name),
        description: String(spec.description || ""),
        category: spec.category || "edit",
        modules: Array.isArray(spec.modules) ? [...spec.modules] : ["*"],
        structural: spec.structural ?? false,
        annotations: spec.annotations ? { ...spec.annotations } : { readOnlyHint: spec.category === "read" || spec.category === "review", openWorldHint: false },
        inputSchema: spec.inputSchema ? JSON.parse(JSON.stringify(spec.inputSchema)) : { type: "object", properties: {} },
        execute: typeof spec.execute === "function" ? spec.execute : null,
      };
      tools.set(name, entry);
      for (const alias of entry.aliases) aliases.set(alias, name);
      return entry;
    }

    function unregisterTool(name) {
      const entry = tools.get(name);
      if (!entry) return false;
      for (const alias of entry.aliases) aliases.delete(alias);
      return tools.delete(name);
    }

    function resolveName(nameOrAlias) {
      const raw = String(nameOrAlias || "").trim();
      if (!raw) return "";
      if (tools.has(raw)) return raw;
      return aliases.get(raw) || "";
    }

    function getTool(nameOrAlias) {
      const resolved = resolveName(nameOrAlias);
      return resolved ? tools.get(resolved) || null : null;
    }

    function listTools({ module: mod, category } = {}) {
      const out = [];
      for (const entry of tools.values()) {
        if (category && entry.category !== category) continue;
        if (mod && !entry.modules.includes("*") && !entry.modules.includes(mod)) continue;
        out.push(entry);
      }
      out.sort((a, b) => compareNames(a.name, b.name));
      return out;
    }

    /** MCP tools/list 응답의 `tools` 배열과 같은 순수 JSON 명세를 내보낸다. */
    function toMcpToolList(filter = {}) {
      return {
        tools: listTools(filter).map((entry) => ({
          name: entry.name,
          title: entry.title,
          description: entry.description,
          inputSchema: JSON.parse(JSON.stringify(entry.inputSchema)),
          annotations: { ...entry.annotations },
        })),
      };
    }

    function validateArgs(nameOrAlias, args) {
      const entry = getTool(nameOrAlias);
      if (!entry) return { ok: false, errors: [`알 수 없는 도구입니다: ${nameOrAlias}`] };
      return validateAgainstSchema(entry.inputSchema, args);
    }

    async function callTool(nameOrAlias, args, ctx) {
      const entry = getTool(nameOrAlias);
      if (!entry) {
        const msg = `알 수 없는 도구입니다: ${nameOrAlias}`;
        return { content: [{ type: "text", text: msg }], isError: true };
      }
      if (ctx?.mod && !entry.modules.includes("*") && !entry.modules.includes(ctx.mod)) {
        const msg = `현재 모듈(${ctx.mod})에서 지원하지 않는 도구입니다: ${entry.name}`;
        return { content: [{ type: "text", text: msg }], isError: true };
      }
      const check = validateAgainstSchema(entry.inputSchema, args ?? {});
      if (!check.ok) {
        const msg = check.errors.join("; ");
        return { content: [{ type: "text", text: msg }], structuredContent: { errors: check.errors }, isError: true };
      }
      if (typeof entry.execute !== "function") {
        const msg = `도구 실행기가 연결되지 않았습니다: ${entry.name}`;
        return { content: [{ type: "text", text: msg }], isError: true };
      }
      try {
        const result = await entry.execute(args ?? {}, ctx);
        const text = typeof result === "string" ? result : JSON.stringify(result);
        return {
          content: [{ type: "text", text }],
          structuredContent: result && typeof result === "object" ? result : { value: result },
          isError: false,
        };
      } catch (err) {
        const msg = String(err?.message || err);
        return { content: [{ type: "text", text: msg }], isError: true };
      }
    }

    function isStructuralOperation(op) {
      const kind = opKind(op);
      const entry = getTool(kind);
      if (!entry) return false;
      return typeof entry.structural === "function" ? Boolean(entry.structural(op)) : Boolean(entry.structural);
    }

    /** 적용 전 자기 검토(Review): 액션 스키마·모듈 적합성·도메인 검증을 통합 실행한다. */
    async function reviewOperations(mod, operations, { verifyDomain, maxOperations = MAX_OPERATIONS } = {}) {
      const list = Array.isArray(operations) ? operations : [];
      if (list.length === 0) {
        return { ok: true, stage: "review", checkedCount: 0, issues: [], summary: "검토할 편집 연산이 없습니다." };
      }
      const issues = [];
      if (list.length > maxOperations) {
        issues.push(`편집 연산 개수(${list.length})가 허용 상한(${maxOperations})을 초과했습니다.`);
      }
      for (let i = 0; i < Math.min(list.length, maxOperations); i += 1) {
        const op = list[i];
        if (!op || typeof op !== "object" || Array.isArray(op)) {
          issues.push(`연산 #${i + 1}: 유효한 객체가 아닙니다.`);
          continue;
        }
        const kind = opKind(op);
        const entry = getTool(kind);
        if (!entry || entry.category !== "edit") {
          issues.push(`연산 #${i + 1}: 등록되지 않은 편집 액션입니다(${kind || "비어 있음"}).`);
          continue;
        }
        if (mod && !entry.modules.includes("*") && !entry.modules.includes(mod)) {
          issues.push(`연산 #${i + 1}(${entry.name}): 현재 모듈(${mod})에서 지원하지 않는 액션입니다.`);
          continue;
        }
        const check = validateAgainstSchema(entry.inputSchema, op);
        if (!check.ok) {
          for (const err of check.errors) issues.push(`연산 #${i + 1}(${entry.name}): ${err}`);
        }
        issues.push(...checkDomainSanity(mod, op, i));
      }
      if (issues.length === 0 && typeof verifyDomain === "function") {
        const domainRes = await verifyDomain(mod, list);
        if (domainRes && !domainRes.ok && Array.isArray(domainRes.issues)) {
          issues.push(...domainRes.issues);
        }
      }
      const ok = issues.length === 0;
      return {
        ok,
        stage: "review",
        checkedCount: list.length,
        issues,
        summary: ok
          ? `편집 액션 ${list.length}건 자체 검토 통과`
          : `편집 액션 자체 검토에서 ${issues.length}건의 문제를 발견했습니다.`,
      };
    }

    function bindEditExecutor(dispatchFn) {
      if (typeof dispatchFn !== "function") return;
      for (const entry of tools.values()) {
        if (entry.category === "edit" && typeof entry.execute !== "function") {
          entry.execute = (args, ctx) => dispatchFn(entry.name, args, ctx);
        }
      }
    }

    return {
      registerTool,
      unregisterTool,
      resolveName,
      getTool,
      listTools,
      toMcpToolList,
      validateArgs,
      callTool,
      bindEditExecutor,
      isStructuralOperation,
      reviewOperations,
    };
  }

  function createDefaultToolRegistry(executors = {}, { verifyDomain: defaultVerifyDomain } = {}) {
    const registry = createToolRegistry();
    const findExecutor = (spec) => executors[spec.name]
      || (spec.aliases || []).map((a) => executors[a]).find((fn) => typeof fn === "function")
      || null;
    for (const spec of BUILTIN_TOOL_SPECS) {
      registry.registerTool({ ...spec, execute: findExecutor(spec) });
    }
    if (!executors["copilot.review_edits"] && !executors.review_proposed_edits) {
      const reviewEntry = registry.getTool("copilot.review_edits");
      if (reviewEntry) {
        reviewEntry.execute = (args, ctx) => registry.reviewOperations(args.module, args.operations, {
          verifyDomain: ctx?.verifyDomain || defaultVerifyDomain,
        });
      }
    }
    // Replace the built-in read specs with the engine's shared registry so the action loop and
    // the MCP server use one tool list (names, descriptions, modules and JSON Schemas).
    registry.syncSharedReadTools = (rawSpecs) => {
      if (!Array.isArray(rawSpecs)) return 0;
      let updated = 0;
      for (const raw of rawSpecs) {
        if (!raw || typeof raw !== "object") continue;
        const name = String(raw.name || "").trim();
        if (!name) continue;
        const existing = registry.getTool(name);
        const aliases = existing && existing.category === "read" ? [...existing.aliases] : [];
        const moduleName = String(raw.module || "").trim().toUpperCase();
        const modules = moduleName === "DOC" ? ["DOC", "HWP"] : moduleName ? [moduleName] : (existing?.modules || ["*"]);
        let inputSchema = raw.inputSchema ?? raw.input_schema;
        if (typeof inputSchema === "string") {
          try {
            inputSchema = JSON.parse(inputSchema);
          } catch {
            inputSchema = null;
          }
        }
        if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema)) continue;
        const spec = {
          name,
          aliases,
          title: existing?.title || name,
          description: String(raw.description ?? existing?.description ?? ""),
          category: "read",
          modules,
          structural: false,
          annotations: existing?.annotations || READ_TOOL_ANNOTATIONS,
          inputSchema,
          execute: existing?.execute || findExecutor({ name, aliases }),
        };
        if (existing) registry.unregisterTool(existing.name);
        registry.registerTool(spec);
        updated += 1;
      }
      return updated;
    };
    return registry;
  }

  let activeRegistry = null;
  function registerActiveRegistry(instance) {
    activeRegistry = instance || null;
  }
  function getActiveRegistry() {
    return activeRegistry;
  }

  host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__ = Object.freeze({
    BUILTIN_TOOL_SPECS,
    MAX_OPERATIONS,
    isDocItemStructural,
    isDocReplaceStructural,
    isSlideUpdateStructural,
    createToolRegistry,
    createDefaultToolRegistry,
    registerActiveRegistry,
    getActiveRegistry,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
