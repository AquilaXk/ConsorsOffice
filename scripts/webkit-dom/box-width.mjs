// Box-control width and alignment measurement (PD-1093): every visible box control (input, textarea,
// combo, stepper/unit field, HWP field, colour chip) is measured for its width token and its place in
// the modal's label column and box start/end alignment lines. `collectBoxWidths` runs in the page and
// returns plain geometry only; `analyzeBoxWidths` judges it in Node with the shared width tokens and the
// documented exception categories.

export const BOX_WIDTH_TOLERANCE_PX = 0.5;
export const BOX_ALIGN_TOLERANCE_PX = 1;
// A combo whose longest choice needs more than 0.5px beyond the trigger width already renders an
// ellipsis in WebKit, so the measured need must fit inside half a pixel to keep ellipsis at zero.
export const COMBO_WIDTH_TOLERANCE_PX = 0.5;

/**
 * PD-1186 / PD-1187 (rework 3): full row width is allowed for listed text inputs only - names,
 * titles, subjects, authors, keywords, descriptions, paths, URLs, formulas and alt text. Reference
 * captures show these fields spanning the field column (document properties dialog 371px, box 272px
 * = 73%; options paths wider than half the dialog). Every control that may keep `--control-width-full`
 * is listed here by its stable control key (`#id`, `aria:…` or element name) with the reason; any
 * other full-width box, input or combo is a runtime `full-abuse` violation.
 */
export const FULL_WIDTH_ALLOWLIST = [
  // Names, titles, authors and keywords (reference captures show these fields spanning the field column).
  { id: "#base-field-name", reason: "필드 이름" },
  { id: "#base-import-table-name", reason: "테이블 이름" },
  { id: "#doc-bm-name", reason: "책갈피 이름" },
  { id: "#doc-cap-new-label", reason: "캡션 레이블 이름" },
  { id: "#doc-form-name", reason: "양식 컨트롤 이름" },
  { id: "#doc-lbl-detail-name", reason: "레이블 이름" },
  { id: "#doc-placeholder-name", reason: "태그 이름" },
  { id: "#doc-rule-field", reason: "병합 필드 이름" },
  { id: "#doc-rule-compare", reason: "병합 규칙 비교 대상 값(긴 텍스트)" },
  { id: "#doc-st-name", reason: "스타일 이름" },
  { id: "#sheet-name-edit-name", reason: "정의 이름" },
  { id: "#sheet-newcellstyle-name", reason: "셀 스타일 이름" },
  { id: "#sheet-scenario-name", reason: "시나리오 이름" },
  { id: "#sheet-ts-name", reason: "표 스타일 이름" },
  { id: "#slide-audio-record-name", reason: "소리 녹음 이름" },
  { id: "#pages-template-name", reason: "템플릿 이름" },
  { id: "#ribbon-rename-name", reason: "리본 표시 이름" },
  { id: "#doc-opt-ribbon-rename-input", reason: "리본 표시 이름" },
  { id: "#doc-opt-quick-modify-input", reason: "빠른 실행 표시 이름" },
  { id: "#export-file-name", reason: "문서 이름" },
  { id: "#pdf-merge-savename", reason: "저장 파일명" },
  { id: "#doc-opt-user-name", reason: "사용자 이름" },
  { id: "#sheet-opt-user-name", reason: "사용자 이름" },
  { id: "#slide-opt-user-name", reason: "사용자 이름" },
  { id: "#sheet-note-author", reason: "메모 작성자 이름" },
  { id: "#doc-prop-title", reason: "문서 제목" },
  { id: "#doc-prop-subject", reason: "문서 주제" },
  { id: "#doc-prop-author", reason: "문서 작성자 이름" },
  { id: "#doc-prop-keywords", reason: "문서 키워드" },
  { id: "#doc-prop-comments", reason: "문서 설명(긴 텍스트)" },
  { id: "#doc-src-f-Title", reason: "원본 제목" },
  { id: "#doc-src-tag", reason: "원본 태그 이름" },
  { id: "#doc-src-authors", reason: "원본 저자(긴 텍스트)" },
  { id: "#doc-chart-title-input", reason: "차트 제목" },
  { id: "#sheet-chart-heading", reason: "차트 제목" },
  { id: "#sheet-chart-x-title", reason: "차트 축 제목(긴 텍스트)" },
  { id: "#sheet-chart-y-title", reason: "차트 축 제목(긴 텍스트)" },
  { id: "#sheet-pchart-title", reason: "차트 제목" },
  { id: "#slide-chart-heading", reason: "차트 제목" },
  { id: "#board-chart-title", reason: "차트 제목" },
  // Long text, paths, URLs, descriptors and alt text.
  { id: "#doc-cap-text", reason: "캡션 텍스트(긴 텍스트)" },
  { id: "#doc-form-label", reason: "양식 컨트롤 라벨(긴 텍스트)" },
  { id: "#doc-fld-code", reason: "필드 코드(수식)" },
  { id: "#doc-greet-fallback", reason: "인사말 텍스트(긴 텍스트)" },
  { id: "#doc-link-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#doc-link-address", reason: "웹 주소·파일 위치(긴 텍스트)" },
  { id: "#doc-link-current-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#doc-link-email-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#doc-link-email-address", reason: "전자 메일 주소(긴 텍스트)" },
  { id: "#sheet-link-text", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#sheet-link-address", reason: "주소(긴 텍스트)" },
  { id: "#sheet-link-tip-text", reason: "화면 설명 텍스트(긴 텍스트)" },
  { id: "#slide-footer-text", reason: "바닥글 텍스트(긴 텍스트)" },
  { id: "#slide-hf-header", reason: "머리글 텍스트(긴 텍스트)" },
  { id: "#slide-hf-footer", reason: "바닥글 텍스트(긴 텍스트)" },
  { id: "#doc-image-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#sheet-image-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#slide-image-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#doc-chart-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#sheet-chart-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#slide-chart-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#doc-chart-categories", reason: "차트 항목 목록(긴 텍스트)" },
  { id: "#slide-chart-categories", reason: "차트 항목 목록(긴 텍스트)" },
  { id: "#doc-shape-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#sheet-shape-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#slide-shape-alt", reason: "대체 텍스트(긴 텍스트)" },
  { id: "#doc-shape-text", reason: "도형 텍스트(긴 텍스트)" },
  { id: "#sheet-shape-text", reason: "도형 텍스트(긴 텍스트)" },
  { id: "#slide-shape-text", reason: "도형 텍스트(긴 텍스트)" },
  { id: "#doc-tp-alt-title", reason: "표 대체 텍스트 제목(긴 텍스트)" },
  { id: "#doc-tp-alt-desc", reason: "표 대체 텍스트 설명(긴 텍스트)" },
  { id: "#doc-wm-text", reason: "워터마크 텍스트(긴 텍스트)" },
  { id: "#doc-math-ink-latex", reason: "수식 입력(긴 텍스트)" },
  { id: "#pdf-highlight-text", reason: "주석 문구(긴 텍스트)" },
  { id: "#doc-opt-save-autorecover-path", reason: "자동 복구 파일 위치(경로)" },
  { id: "#doc-opt-save-local-path", reason: "기본 로컬 파일 위치(경로)" },
  { id: "#doc-opt-save-template-path", reason: "기본 개인 서식 파일 위치(경로)" },
  { id: "#doc-opt-save-server-draft-path", reason: "서버 임시 보관 위치(경로)" },
  { id: "#pdf-merge-files", reason: "병합 파일 경로" },
  { id: "#pdf-merge-location", reason: "저장 위치 경로" },
  { id: "#pdf-split-location", reason: "저장 위치 경로" },
  { id: "#sheet-link-current-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#sheet-link-email-address", reason: "전자 메일 주소(URL)" },
  { id: "#sheet-link-email-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#sheet-link-new-label", reason: "표시할 텍스트(긴 텍스트)" },
  { id: "#sheet-link-new-path", reason: "새 문서 전체 경로(경로)" },
  { id: "#sheet-link-ref", reason: "셀 참조·범위 입력(수식)" },
  { id: "#copilot-provider-url", reason: "엔드포인트 URL(긴 텍스트)" },
  { id: "#copilot-skill-prompt", reason: "스킬 규칙(긴 텍스트)" },
  { id: "#formula-input", reason: "수식 입력줄(긴 텍스트)" },
  { id: "#base-field-formula", reason: "수식" },
  { id: "#base-field-options", reason: "선택 옵션 목록(긴 텍스트)" },
  { id: "#doc-rule-ask-default", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-rule-bookmark-text", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-rule-prompt", reason: "여러 줄 긴 텍스트" },
  { id: "#sheet-cf-formula", reason: "조건부 서식 수식" },
  { id: "#sheet-cf-range", reason: "적용 범위(셀 참조·범위)" },
  { id: "#sheet-numfmt-code", reason: "셀 서식 코드(수식)" },
  // Multi-line text areas.
  { id: "#copilot-custom-instruction", reason: "여러 줄 긴 텍스트" },
  { id: "#copilot-mcp-config", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-chart-series", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-comment-input", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-env-from", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-env-to", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-lbl-text", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-rule-false", reason: "여러 줄 긴 텍스트" },
  { id: "#doc-rule-true", reason: "여러 줄 긴 텍스트" },
  { id: "#sheet-dv-err", reason: "여러 줄 긴 텍스트" },
  { id: "#sheet-dv-prompt", reason: "여러 줄 긴 텍스트" },
  { id: "#sheet-note-text", reason: "여러 줄 긴 텍스트" },
  { id: "#sheet-scenario-comment", reason: "설명(긴 텍스트)" },
  { id: "#sheet-name-edit-comment", reason: "설명(긴 텍스트)" },
  { id: "#slide-chart-series", reason: "여러 줄 긴 텍스트" },
  { id: "#sp-hf-edit-left", reason: "여러 줄 긴 텍스트" },
  { id: "#sp-hf-edit-center", reason: "여러 줄 긴 텍스트" },
  { id: "#sp-hf-edit-right", reason: "여러 줄 긴 텍스트" },
  // HWP names, paths and long text.
  { id: "#hyperlink-text", reason: "표시할 문자열(긴 텍스트)" },
  { id: "#hyperlink-uri", reason: "연결할 주소(긴 텍스트)" },
  { id: "aria:차트 항목", reason: "차트 항목 목록(긴 텍스트)" },
  { id: "aria:차트 계열 값", reason: "차트 계열 값 목록(긴 텍스트)" },
  { id: "#doc-info-title", reason: "문서 제목" },
  { id: "#doc-info-subject", reason: "문서 주제" },
  { id: "#doc-info-keywords", reason: "문서 키워드(긴 텍스트)" },
  { id: "#doc-info-description", reason: "문서 설명(긴 텍스트)" },
  { id: "#doc-info-gen-1", reason: "문서 위치 경로" },
  { id: "aria:파일 이름", reason: "문서 파일 이름" },
  { id: "aria:파일 이름만 미리 보기", reason: "파일 이름 미리 보기" },
  { id: "aria:경로 포함 미리 보기", reason: "파일 경로 미리 보기" },
  { id: "input.bm-name-input", reason: "책갈피 이름" },
  { id: "input.field-edit-input", reason: "필드 이름·안내 문구" },
  { id: "#hwp-memo-text", reason: "여러 줄 긴 메모 내용" },
  { id: "textarea.field-edit-textarea", reason: "여러 줄 긴 텍스트" },
  { id: "textarea.eq-script", reason: "수식 스크립트(긴 텍스트)" },
  { id: "textarea.eq-props-script", reason: "수식 스크립트(긴 텍스트)" },
  { id: "#pp-pic-file-name", reason: "그림 파일 이름·경로 미리 보기" },
  { id: "#pp-fill-image-file", reason: "채우기 그림 파일 이름·경로" },
  { id: "#link-destination-uri", reason: "연결 대상 경로(URL·파일 경로)" },
  // Pivot option fields and option-panel wide editors.
  { id: "#sheet-pivot-opt-name", reason: "피벗 테이블 이름" },
  { id: "#sheet-pivot-opt-alt-desc", reason: "피벗 테이블 대체 텍스트 설명(긴 텍스트)" },
  { id: "#sheet-custom-lists-items", reason: "사용자 지정 목록 항목(여러 줄 텍스트)" },
  { id: "#sheet-opt-layout-import-range", reason: "기본 레이아웃 가져오기 범위 입력" },
  { id: "#doc-opt-adv-mail-address", reason: "우편 주소(여러 줄 긴 텍스트)" },
];

/**
 * PD-1187 (re-verified in rework 3 against reference measurements): a combo may exceed the default
 * `md` token only when the measured longest choice needs it. Reference combos measure 122px (pivot
 * options) to 261px (options general screen-tip style), so `lg` 200px matches the spreadsheet save
 * format combo (198px) and `xl` 248px stays within 13px of the widest reference combo. `xl` additionally
 * needs a documented reason, a measured need above lg and a longest choice that matches the runtime
 * measurement; the audit fails `combo-overwidth`/`combo-xl-exception` when any of these is missing.
 */
export const COMBO_XL_EXCEPTIONS = [
  { id: "#copilot-provider-kind", reason: "제공자 종류 선택지에 사용자 지정 로컬 서버 주소가 포함", longestChoice: "사용자 지정 로컬 서버 (127.0.0.1)", requiredWidth: 201.1 },
  { id: "#sheet-cfq-format-select", reason: "조건부 서식 서식 목록의 긴 색 조합 선택지", longestChoice: "진한 빨강 텍스트가 있는 연한 빨강 채우기", requiredWidth: 234.2 },
  { id: "#sheet-opt-save-fmt", reason: "시트 저장 형식 선택지의 긴 제품 형식 이름", longestChoice: "ODS 스프레드시트 (*.ods)", requiredWidth: 232.4 },
  { id: "#slide-colors-fonts", reason: "색 구성표 글꼴 선택지의 병기 글꼴 이름", longestChoice: "본고딕 (Noto Sans KR / Noto Sans KR)", requiredWidth: 246.4 },
  { id: "#slide-colors-bg", reason: "색 구성표 배경 선택지의 긴 그라데이션 이름", longestChoice: "스타일 8 (강조 어두운 그라데이션)", requiredWidth: 202.8 },
  { id: "#slide-opt-save-fmt", reason: "슬라이드 저장 형식 선택지의 긴 제품 형식 이름", longestChoice: "ODP 프레젠테이션 (*.odp)", requiredWidth: 233.4 },
  { id: "#doc-opt-screentip-style", reason: "Linux Noto Sans CJK KR에서 화면 설명 선택지 실측 폭이 lg 내용 폭을 넘음", longestChoice: "화면 설명에 기능 설명 표시 안 함", requiredWidth: 216.5 },
  { id: "#doc-opt-a11y-screentip-style", reason: "Linux Noto Sans CJK KR에서 화면 설명 선택지 실측 폭이 lg 내용 폭을 넘음", longestChoice: "화면 설명에 기능 설명 표시 안 함", requiredWidth: 216.5 },
  { id: "#sheet-opt-a11y-screentip-style", reason: "Linux Noto Sans CJK KR에서 화면 설명 선택지 실측 폭이 lg 내용 폭을 넘음", longestChoice: "화면 설명에 기능 설명 표시 안 함", requiredWidth: 216.5 },
  { id: "#slide-opt-a11y-screentip-style", reason: "Linux Noto Sans CJK KR에서 화면 설명 선택지 실측 폭이 lg 내용 폭을 넘음", longestChoice: "화면 설명에 기능 설명 표시 안 함", requiredWidth: 216.5 },
  { id: "#doc-opt-save-fmt", reason: "Noto Sans KR 실측에서 저장 형식 선택지가 lg 내용 폭을 넘음", longestChoice: "OpenDocument 텍스트 (*.odt)", requiredWidth: 200.9 },
  { id: "#doc-rule-kind", reason: "Noto Sans KR 실측에서 병합 규칙 종류 선택지가 lg 내용 폭을 넘음", longestChoice: "조건에 맞으면 레코드 건너뛰기…", requiredWidth: 201.1 },
  { id: "#doc-opt-adv-update-style-match", reason: "문서 옵션 고급 탭 번호 매기기·글머리 기호 패턴 선택지가 lg 내용 폭을 넘음", longestChoice: "이전 번호 매기기 및 글머리 기호 패턴 유지", requiredWidth: 237.6 },
];

/** Longest choice of one combo measured in the trigger's own text style, plus the box width it needs. */
export const comboNeedOf = (item) => item?.comboNeed ?? null;

/** Stable control id of a box item: explicit controlId, `#id` in the name, or the select id. */
export function controlIdOf(item) {
  return item?.controlId
    || (/^([a-z]+)?#([A-Za-z0-9_-]+)/.exec(item?.name ?? "") ? `#${/#([A-Za-z0-9_-]+)/.exec(item?.name ?? "")[1]}` : "")
    || (/\[data-select-id="([^"]+)"\]/.exec(item?.name ?? "") ? `#${/\[data-select-id="([^"]+)"\]/.exec(item?.name ?? "")[1]}` : "");
}

/** Exception entry for an xl combo, or null. */
export function comboXlExceptionEntry(item) {
  const controlId = controlIdOf(item);
  return controlId ? COMBO_XL_EXCEPTIONS.find((entry) => entry.id === controlId) ?? null : null;
}

/**
 * Ratio of a token box's width to the dialog's content width above which it dominates a row.
 * Re-verified in rework 3 against reference captures: options general combos are 18.4-33.0% of the
 * content width, the save tab format combo is 31.2% and pivot options combos and steppers are 15.9%
 * and 13.4%. Our dialogs are narrower (338-630px content vs 634-927px reference), so the absolute
 * reference widths map to md/lg/xl tokens and a combo or number field may never take more than 60%
 * of the content width (previously 65%).
 */
export const MAX_TOKEN_CONTENT_RATIO = 0.60;

const FULL_WIDTH_ALLOWLIST_MAP = new Map(FULL_WIDTH_ALLOWLIST.map((entry) => [entry.id, entry]));

/** Allowlist entry for a full-width control, or null when its full width is not justified. */
export function fullWidthAllowlistEntry(item) {
  const controlId = controlIdOf(item);
  return controlId ? FULL_WIDTH_ALLOWLIST_MAP.get(controlId) ?? null : null;
}

/** Runs in the page: `[rootSelector, controlSelector]` in, one geometry entry per visible box control out. */
export function collectBoxWidths([rootSelector, controlSelector]) {
  const WRAPPER_SELECTOR = ".eo-stepper, .sb-size-group, .sb-ls-group, .hwp-rc-count-field, .hwp-zoom-field, .hwp-nn-field, .hwp-unit-field";
  const GRID_SELECTOR = ".base-grid-table, #board-chart-data, .sheet-grid";
  const root = !rootSelector || rootSelector === "body" || rootSelector === "document"
    ? document
    : rootSelector === "__visible_hwp_dialog__"
      ? ([...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
        }) || null)
      : (document.getElementById(rootSelector) || document.querySelector(rootSelector));
  if (!root) return [];
  const shown = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const round = (n) => Math.round(n * 100) / 100;
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
  };
  const nameOf = (el) => {
    if (!el) return "?";
    const ownId = el.id ? `#${el.id}` : "";
    const dataId = el.dataset?.selectId || el.closest?.(".custom-select")?.dataset?.selectId;
    const childId = !ownId && !dataId ? el.querySelector("input[id], select[id], [id]")?.id : "";
    const id = ownId || (dataId ? `[data-select-id="${dataId}"]` : childId ? `#${childId}` : "");
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const controlKeyOf = (box, valueEl) => {
    const ownId = box.id || box.dataset?.selectId || box.closest?.(".custom-select")?.dataset?.selectId || valueEl?.id || box.querySelector?.("input[id], select[id], textarea[id], [id]")?.id || "";
    if (ownId) return `#${ownId}`;
    const aria = box.getAttribute?.("aria-label") || valueEl?.getAttribute?.("aria-label") || box.querySelector?.("[aria-label]")?.getAttribute?.("aria-label") || "";
    if (aria) return `aria:${aria}`;
    return nameOf(box);
  };
  const textRect = (el) => {
    if (!el) return null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity; let found = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width <= 1 || r.height <= 0) continue;
        found = true;
        left = Math.min(left, r.left); right = Math.max(right, r.right);
        top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom);
      }
    }
    return found ? { left: round(left), right: round(right), top: round(top), bottom: round(bottom) } : null;
  };
  const wrapped = (el) => {
    const wrapper = el.closest(WRAPPER_SELECTOR);
    return wrapper && wrapper !== el ? wrapper : null;
  };
  const leadingIconOf = (box) => {
    let icon = box.querySelector(":scope > .sb-ls-icon");
    if (!icon) icon = box.closest(".sheet-filter-search")?.querySelector(".sheet-filter-search-icon") || box.closest(".cp-input-wrap")?.querySelector(".cp-slash") || null;
    if (!icon || !shown(icon)) return null;
    const r = icon.getBoundingClientRect();
    return { name: nameOf(icon), left: round(r.left), right: round(r.right), width: round(r.width) };
  };
  const contentRightOf = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return rect.right - (Number.parseFloat(style.borderRightWidth) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  };
  const fillOf = (el, rect) => {
    const style = getComputedStyle(el);
    const isAbs = style.position === "absolute" || style.position === "fixed";
    const parent = isAbs ? (el.offsetParent || el.parentElement) : el.parentElement;
    if (!parent) return { fillGap: null, leftInset: null, trailing: false, positioned: isAbs };
    const parentStyle = getComputedStyle(parent);
    const parentRect = parent.getBoundingClientRect();
    const leftInset = round(rect.left - (parentRect.left + (Number.parseFloat(parentStyle.borderLeftWidth) || 0) + (Number.parseFloat(parentStyle.paddingLeft) || 0)));
    if (!isAbs) {
      // A control with a visible sibling to its right fills the row up to that sibling minus the row gap.
      const rowRight = contentRightOf(parent);
      const siblings = [...parent.children].filter((c) => c !== el && shown(c));
      const trailing = siblings.map((c) => ({ c, r: c.getBoundingClientRect() }))
        .filter(({ r }) => r.left >= rect.right - 1 && Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top) > 1)
        .sort((a, b) => a.r.left - b.r.left);
      const gap = Number.parseFloat(parentStyle.columnGap) || Number.parseFloat(parentStyle.gap) || 0;
      const isGrid = parentStyle.display.includes("grid") || parentStyle.display.includes("flex");
      if (trailing.length) {
        return { fillGap: round(trailing[0].r.left - gap - rect.right), leftInset, trailing: true, positioned: false, flow: isGrid ? parentStyle.display : "block" };
      }
      return { fillGap: round(rowRight - rect.right), leftInset, trailing: false, positioned: false, flow: isGrid ? parentStyle.display : "block" };
    }
    return { fillGap: round(contentRightOf(parent) - rect.right), leftInset, trailing: false, positioned: true, flow: "absolute" };
  };
  const expectedTokenOf = (box) => {
    if (box?.dataset?.widthToken) return box.dataset.widthToken;
    const cs = box?.closest?.(".custom-select");
    if (cs?.dataset?.widthToken) return cs.dataset.widthToken;
    const selId = cs?.dataset?.selectId;
    if (selId) {
      const sel = document.getElementById(selId);
      if (sel?.dataset?.widthToken) return sel.dataset.widthToken;
    }
    return null;
  };
  const dialogContentWidth = (() => {
    if (!root || root === document) return null;
    const dialogLike = root.matches?.("dialog, .dialog-wrap, .find-dialog, [role='dialog']")
      || Boolean(root.querySelector?.(":scope > .dialog-wrap, :scope > .modal-overlay, .dialog-wrap"));
    if (!dialogLike) return null;
    const bodies = [...(root.querySelectorAll?.(".dialog-body") || [])].filter(shown);
    const target = root.matches?.(".dialog-body") ? root : (bodies[0] || root);
    const style = getComputedStyle(target);
    const width = target.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
    return width > 0 ? round(width) : null;
  })();
  const comboNeedOfEl = (box, valueEl) => {
    if (!valueEl) return null;
    const comboRoot = box.closest?.(".custom-select") || box.querySelector?.(".custom-select") || null;
    const select = comboRoot?.querySelector?.("select") || box.querySelector?.("select") || box.parentElement?.querySelector?.("select") || null;
    if (!select) return null;
    const options = [...select.options].filter((option) => !option.disabled).map((option) => (option.textContent || "").trim()).filter(Boolean);
    if (!options.length) return null;
    const trigger = valueEl.closest?.(".custom-select-trigger") || box;
    const triggerRect = trigger.getBoundingClientRect();
    const valueStyle = getComputedStyle(valueEl);
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;pointer-events:none;";
    probe.style.fontFamily = valueStyle.fontFamily;
    probe.style.fontSize = valueStyle.fontSize;
    probe.style.fontWeight = valueStyle.fontWeight;
    probe.style.fontStyle = valueStyle.fontStyle;
    probe.style.letterSpacing = valueStyle.letterSpacing;
    document.body.appendChild(probe);
    let longest = "";
    let maxText = 0;
    for (const text of options) {
      probe.textContent = text;
      const width = probe.getBoundingClientRect().width;
      if (width > maxText) { maxText = width; longest = text; }
    }
    probe.remove();
    const chrome = triggerRect.width - valueEl.clientWidth;
    const svg = valueEl.querySelector("svg");
    let iconExtra = 0;
    if (svg) {
      const svgRect = svg.getBoundingClientRect();
      iconExtra = svgRect.width + (Number.parseFloat(valueStyle.columnGap) || 0) + (Number.parseFloat(valueStyle.gap) || 0);
    }
    return {
      longest,
      textWidth: round(maxText),
      requiredWidth: round(chrome + iconExtra + maxText + 0.5),
      optionCount: options.length,
      comboBoxWidth: round(triggerRect.width),
    };
  };
  const items = [];
  const seen = new Set();
  const record = (box, kind, valueEl) => {
    if (!box || seen.has(box) || !shown(box)) return;
    seen.add(box);
    const rect = boxOf(box);
    const style = getComputedStyle(box);
    const valueStyle = valueEl ? getComputedStyle(valueEl) : null;
    const iconOnly = Boolean(valueEl && valueEl.querySelector("svg") && !textRect(valueEl));
    const leadingIcon = leadingIconOf(box);
    const inGrid = Boolean(box.closest(GRID_SELECTOR));
    const fill = fillOf(box, rect);
    const comboNeed = kind === "custom-select" || kind === "sb-ls-group" ? comboNeedOfEl(box, valueEl) : null;
    items.push({
      name: nameOf(box),
      controlId: controlKeyOf(box, valueEl),
      kind,
      value: valueEl ? nameOf(valueEl) : null,
      classes: [...box.classList],
      expectedToken: expectedTokenOf(box),
      box: rect,
      contentWidth: dialogContentWidth,
      comboNeed,
      textAlign: valueEl && valueStyle ? valueStyle.textAlign : null,
      overflow: round(Math.max(0, box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight)),
      leadingIcon,
      iconOnly,
      colorChip: kind === "color-chip",
      inGrid,
      position: style.position,
      ...fill,
    });
  };
  for (const box of root.querySelectorAll(".eo-stepper")) {
    if (box.closest(".sb-color-host")) continue;
    record(box, "eo-stepper", box.querySelector(':scope > input[type="number"], :scope > input'));
  }
  for (const box of root.querySelectorAll(".sb-size-group")) record(box, "sb-size-group", box.querySelector(":scope > .sb-size-input"));
  for (const box of root.querySelectorAll(".sb-ls-group")) {
    record(box, "sb-ls-group", box.querySelector(".custom-select-value") || box.querySelector(":scope > input.sb-ls-select") || box.querySelector(":scope > .custom-select-trigger"));
  }
  for (const box of root.querySelectorAll(".hwp-rc-count-field")) record(box, "hwp-rc-count-field", box.querySelector(".hwp-rc-count"));
  for (const box of root.querySelectorAll(".hwp-zoom-field")) record(box, "hwp-zoom-field", box.querySelector(".hwp-zoom-box input") || box.querySelector("input"));
  for (const box of root.querySelectorAll(".hwp-unit-field")) record(box, "hwp-unit-field", box.querySelector(".hwp-unit-box input") || box.querySelector("input"));
  for (const box of root.querySelectorAll(".hwp-nn-field")) record(box, "hwp-nn-field", box.querySelector("input"));
  for (const el of root.querySelectorAll(".custom-select-trigger")) {
    if (wrapped(el)) continue;
    record(el, "custom-select", el.querySelector(".custom-select-value") || el);
  }
  const inputSelector = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]):not([type="file"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"])';
  for (const el of root.querySelectorAll(inputSelector)) {
    if (wrapped(el) || el.classList.contains("native-select-hidden")) continue;
    record(el, "input", el);
  }
  for (const el of root.querySelectorAll("textarea")) {
    if (wrapped(el)) continue;
    record(el, "textarea", el);
  }
  for (const el of root.querySelectorAll(".dialog-swatch, .sb-color-host > button.dialog-swatch")) {
    if (el.closest(".dialog-swatch-text")) continue;
    record(el, "color-chip", null);
  }
  // Labels: associate each visible dialog label with its nearest control to the right or below it.
  const labels = [...root.querySelectorAll(".dialog-label, .hwp-nn-label")].filter(shown).map((el) => {
    const bounds = textRect(el);
    if (!bounds) return null;
    const center = (bounds.top + bounds.bottom) / 2;
    let beside = null;
    let above = null;
    for (const item of items) {
      if (item.inGrid || item.colorChip) continue;
      const b = item.box;
      const bCenter = (b.top + b.bottom) / 2;
      const sameLine = Math.abs(center - bCenter) <= Math.max(8, Math.min(bounds.bottom - bounds.top, b.height) / 2);
      if (sameLine && b.left >= bounds.right - 3) {
        const gap = b.left - bounds.right;
        if (gap <= 40 && (!beside || gap < beside.gap)) beside = { item, gap };
      }
      const verticalGap = b.top - bounds.bottom;
      const overlap = Math.min(b.right, bounds.right) - Math.max(b.left, bounds.left);
      if (verticalGap >= -3 && verticalGap <= 20 && (overlap >= -12 || Math.abs(b.left - bounds.left) <= 12)) {
        if (!above || verticalGap < above.gap) above = { item, gap: verticalGap };
      }
    }
    const best = beside ?? above;
    if (!best) return null;
    return {
      name: nameOf(el),
      text: el.textContent.replace(/\s+/g, " ").trim(),
      boxName: best.item.name,
      boxIndex: items.indexOf(best.item),
      relation: beside ? "beside" : "above",
      gap: round(best.gap),
      left: bounds.left,
      right: bounds.right,
      top: bounds.top,
      bottom: bounds.bottom,
    };
  }).filter(Boolean);
  for (const label of labels) {
    const item = items[label.boxIndex];
    if (item && !item.label) item.label = { name: label.name, text: label.text, relation: label.relation, gap: label.gap, left: label.left, right: label.right };
  }
  return items;
}

/** Documented width exception category of one box item, or null for a normal box. */
export function boxWidthException(item) {
  if (item.inGrid) return { category: "grid-cell", reason: "table/grid cell editor without its own box border; width follows the data cell" };
  if (item.colorChip) return { category: "color-chip", reason: "colour swatch button; the chip and chevron size the button" };
  if (item.leadingIcon) return { category: "leading-icon", reason: "box with an inline leading icon; icon and field share one compact toolbar box" };
  if (item.iconOnly) return { category: "icon-preview", reason: "combo whose value is a visual preview icon rather than text" };
  return null;
}

const WIDTH_CLASS_OF = (kind) => {
  if (kind === "eo-stepper" || kind === "sb-size-group" || kind === "hwp-rc-count-field" || kind === "hwp-zoom-field" || kind === "hwp-nn-field" || kind === "hwp-unit-field") return "sm";
  if (kind === "custom-select" || kind === "sb-ls-group") return "md";
  return "full";
};

const isFull = (item, tol) => {
  if (item.fillGap === null) return false;
  const inset = item.leftInset ?? 0;
  const allowed = inset >= -0.5 && inset <= 32 ? Math.max(tol + 0.5, inset + 0.5) : tol + 0.5;
  return item.fillGap <= allowed;
};

/** Width class measured for one item: `sm` / `md` / `lg` / `xl` / `full` / `other`. */
export function measuredWidthClass(item, tokens = { sm: 88, md: 136, lg: 200, xl: 248 }, tol = BOX_WIDTH_TOLERANCE_PX) {
  const width = item.box?.width ?? 0;
  if (Number.isFinite(tokens.sm) && Math.abs(width - tokens.sm) <= tol) return "sm";
  if (Number.isFinite(tokens.md) && Math.abs(width - tokens.md) <= tol) return "md";
  if (Number.isFinite(tokens.lg) && Math.abs(width - tokens.lg) <= tol) return "lg";
  if (Number.isFinite(tokens.xl) && Math.abs(width - tokens.xl) <= tol) return "xl";
  if (isFull(item, BOX_ALIGN_TOLERANCE_PX) && width >= (Number.isFinite(tokens.sm) ? tokens.sm : 0) - tol) return "full";
  return "other";
}

/** Violations of one scoped collection: `{ rule, key, message }` for PD-1093 / PD-994 / PD-1127. */
export function analyzeBoxWidths(scopeId, items = [], tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }) {
  const out = [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} box-width-${rule} ${item.name}`,
    message: `#${scopeId} box-width-${rule} ${item.name}: ${message}`,
  });
  const normal = [];
  for (const item of items) {
    if (boxWidthException(item)) continue;
    normal.push(item);
    const measured = measuredWidthClass(item, tokens);
    const allow = fullWidthAllowlistEntry(item);
    if (measured === "full" && !allow) {
      push("full-abuse", item, `full row width ${fmt(item.box.width)}px is not an allowlisted long-text field`);
    }
    if (measured === "other") {
      const lgPart = Number.isFinite(tokens.lg) ? `, --control-width-lg ${fmt(tokens.lg)}px` : "";
      const xlPart = Number.isFinite(tokens.xl) ? `, --control-width-xl ${fmt(tokens.xl)}px` : "";
      push("token", item, `width ${fmt(item.box.width)}px is none of --control-width-sm ${fmt(tokens.sm)}px, --control-width-md ${fmt(tokens.md)}px${lgPart}${xlPart}, or full (gap ${item.fillGap === null ? "?" : fmt(item.fillGap)}px)`);
      continue;
    }
    // PD-1187: a valid token width must still leave the row usable: a single box wider than 60% of the
    // dialog body content width dominates the row even when its width is one of the shared tokens.
    if (measured !== "full" && Number.isFinite(item.contentWidth) && item.contentWidth > 0
      && item.box.width / item.contentWidth > MAX_TOKEN_CONTENT_RATIO + 0.001) {
      const percent = Math.round((item.box.width / item.contentWidth) * 1000) / 10;
      push("row-dominance", item, `width ${fmt(item.box.width)}px is ${fmt(percent)}% of dialog content width ${fmt(item.contentWidth)}px (max ${Math.round(MAX_TOKEN_CONTENT_RATIO * 100)}%)`);
    }
    // PD-1187: combos default to md 136px; lg 200px needs a measured longest choice that does not fit md;
    // xl 248px needs both that measurement and a documented exception reason.
    if (item.kind === "custom-select" || item.kind === "sb-ls-group") {
      if (measured === "sm") {
        push("combo-width", item, `combo width class sm (${fmt(item.box.width)}px); combos default to --control-width-md ${fmt(tokens.md)}px`);
      } else if (measured !== "md" && measured !== "lg" && measured !== "xl") {
        push("class", item, `combo width class ${measured} (${fmt(item.box.width)}px), expected a width token (md/lg/xl)`);
      }
      const need = comboNeedOf(item);
      if (need && Number.isFinite(need.requiredWidth)) {
        const boxWidth = need.comboBoxWidth ?? item.box.width;
        if (need.requiredWidth > boxWidth + COMBO_WIDTH_TOLERANCE_PX) {
          push("combo-clip", item, `longest choice "${need.longest}" needs ${fmt(need.requiredWidth)}px, box is ${fmt(boxWidth)}px`);
        }
        const md = tokens.md;
        const lg = tokens.lg;
        const xl = tokens.xl;
        const needToken = Number.isFinite(md) && need.requiredWidth <= md + COMBO_WIDTH_TOLERANCE_PX
          ? "md"
          : Number.isFinite(lg) && need.requiredWidth <= lg + COMBO_WIDTH_TOLERANCE_PX
            ? "lg"
            : Number.isFinite(xl) && need.requiredWidth <= xl + COMBO_WIDTH_TOLERANCE_PX
              ? "xl"
              : "overflow";
        if (measured === "lg" && needToken === "md") {
          push("combo-overwidth", item, `longest choice "${need.longest}" needs ${fmt(need.requiredWidth)}px and fits --control-width-md ${fmt(md)}px; lg is not justified`);
        }
        if (measured === "xl") {
          const exception = comboXlExceptionEntry(item);
          if (exception) {
            if (!(Number.isFinite(exception.requiredWidth) && exception.requiredWidth > (tokens.lg ?? 200))) {
              push("combo-xl-exception", item, `xl exception "${exception.id}" must document a measured need above --control-width-lg ${fmt(tokens.lg ?? 200)}px`);
            }
            if (need.longest && exception.longestChoice && need.longest !== exception.longestChoice) {
              push("combo-xl-exception", item, `xl exception "${exception.id}" documents longest choice "${exception.longestChoice}" but the measured longest choice is "${need.longest}"`);
            }
          } else if (needToken !== "xl") {
            push("combo-overwidth", item, `longest choice "${need.longest}" needs ${fmt(need.requiredWidth)}px; use ${needToken === "overflow" ? "a wider layout" : `--control-width-${needToken} ${fmt(tokens[needToken])}px`} instead of xl`);
          } else {
            push("combo-xl-exception", item, `xl width for longest choice "${need.longest}" (${fmt(need.requiredWidth)}px) requires a documented exception reason`);
          }
        }
      }
    }
    // PD-1127: when a control declares an explicit content-type width token (`data-width-token`),
    // its rendered width must match that exact token (prevents silently stretching short/date fields to 100%).
    if (item.expectedToken) {
      const wanted = item.expectedToken;
      if (wanted === "full") {
        if (measured !== "full") push("token-mismatch", item, `width ${fmt(item.box.width)}px (${measured}) does not match declared data-width-token="full"`);
      } else if (Number.isFinite(tokens[wanted])) {
        if (Math.abs(item.box.width - tokens[wanted]) > BOX_WIDTH_TOLERANCE_PX) {
          push("token-mismatch", item, `width ${fmt(item.box.width)}px does not match declared --control-width-${wanted} (${fmt(tokens[wanted])}px)`);
        }
      } else {
        push("token-mismatch", item, `unknown or missing token for data-width-token="${wanted}"`);
      }
      continue;
    }
    const expected = WIDTH_CLASS_OF(item.kind);
    const classes = item.classes ?? [];
    const isShortClass = classes.includes("eo-ribbon-time-input") || classes.includes("eo-ribbon-popup-input") || classes.includes("dialog-field") || classes.includes("sb-spacing-input");
    const isTextInput = classes.includes("dialog-text-input") || item.kind === "textarea" || classes.includes("cmd-input") || classes.includes("cp-input") || classes.includes("sb-formula-input");
    if (item.kind === "custom-select" || item.kind === "sb-ls-group") {
      // Combo class rules are handled above (md/lg/xl tokens only, no sm and never full).
    } else if (expected === "sm") {
      // Numeric fields use the short token; in a mixed column they take the medium token so the column end line matches.
      if (measured !== "sm" && measured !== "md") push("class", item, `numeric/unit width class ${measured} (${fmt(item.box.width)}px), expected sm or md token`);
    } else if (item.kind === "input") {
      if (isShortClass || classes.includes("dialog-input") || isTextInput) {
        if (measured !== "sm" && measured !== "md" && measured !== "lg" && measured !== "xl" && measured !== "full") push("class", item, `input width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
      } else if (measured !== "full" && measured !== "sm" && measured !== "md" && measured !== "lg" && measured !== "xl") {
        push("class", item, `input width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
      }
    } else if (item.kind === "textarea") {
      if (measured !== "full" && measured !== "sm" && measured !== "md" && measured !== "lg" && measured !== "xl") push("class", item, `textarea width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
    }
  }
  // Alignment lines: boxes stacked in the same vertical column (their left start lines fall within one
  // column band) share the left start line and the right end line; labels beside them share the
  // right-aligned label column edge. Adjacent columns are at least one field width apart, so a 24px
  // band never joins two columns and still catches the 88/136px token drift.
  const clustered = [];
  const fixed = normal.filter((item) => measuredWidthClass(item, tokens) !== "full");
  for (const item of fixed) {
    let found = null;
    for (const cluster of clustered) {
      if (cluster.some((other) => Math.abs(other.box.left - item.box.left) <= 8)) { found = cluster; break; }
    }
    if (found) found.push(item);
    else clustered.push([item]);
  }
  for (const cluster of clustered) {
    if (cluster.length < 2) continue;
    const lefts = cluster.map((item) => item.box.left);
    const leftSpread = round(Math.max(...lefts) - Math.min(...lefts));
    if (leftSpread > BOX_ALIGN_TOLERANCE_PX) {
      const first = cluster[0];
      for (const item of cluster.slice(1)) {
        if (Math.abs(item.box.left - first.box.left) <= BOX_ALIGN_TOLERANCE_PX) continue;
        push("align-start", item, `box start ${fmt(item.box.left)}px differs from ${first.name} start ${fmt(first.box.left)}px (spread ${fmt(leftSpread)}px)`);
      }
    }
    // The end line is compared among boxes of the same width token; a short field beside a medium
    // combo shares the start line while its end line is the token value (88px vs 136px) by design.
    const byClass = new Map();
    for (const item of cluster) {
      const cls = measuredWidthClass(item, tokens);
      byClass.set(cls, [...(byClass.get(cls) ?? []), item]);
    }
    for (const list of byClass.values()) {
      if (list.length < 2) continue;
      const rights = list.map((item) => item.box.right);
      const rightSpread = round(Math.max(...rights) - Math.min(...rights));
      if (rightSpread <= BOX_ALIGN_TOLERANCE_PX) continue;
      const first = list[0];
      for (const item of list.slice(1)) {
        if (Math.abs(item.box.right - first.box.right) <= BOX_ALIGN_TOLERANCE_PX) continue;
        push("align-end", item, `box end ${fmt(item.box.right)}px differs from ${first.name} end ${fmt(first.box.right)}px (spread ${fmt(rightSpread)}px)`);
      }
    }
    const beside = cluster.filter((item) => item.label?.relation === "beside");
    if (beside.length >= 2) {
      const labelRights = beside.map((item) => item.label.right);
      const labelSpread = round(Math.max(...labelRights) - Math.min(...labelRights));
      if (labelSpread > BOX_ALIGN_TOLERANCE_PX) {
        const first = beside[0];
        for (const item of beside.slice(1)) {
          if (Math.abs(item.label.right - first.label.right) <= BOX_ALIGN_TOLERANCE_PX) continue;
          push("label-column", item, `label end ${fmt(item.label.right)}px differs from ${first.label.name} end ${fmt(first.label.right)}px (spread ${fmt(labelSpread)}px)`);
        }
      }
    }
  }
  return out;
}

/** Summarizes a full measurement: width class counts, alignment spreads and exceptions. */
export function summarizeBoxWidths(rows, tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }) {
  const byClass = Number.isFinite(tokens.xl)
    ? { sm: 0, md: 0, lg: 0, xl: 0, full: 0, other: 0 }
    : Number.isFinite(tokens.lg)
      ? { sm: 0, md: 0, lg: 0, full: 0, other: 0 }
      : { sm: 0, md: 0, full: 0, other: 0 };
  const exceptions = [];
  const violations = [];
  const widths = {};
  let maxStartSpread = 0;
  let maxEndSpread = 0;
  let maxLabelSpread = 0;
  for (const row of rows ?? []) {
    for (const item of row.items ?? []) {
      const exc = boxWidthException(item);
      if (exc) {
        exceptions.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.scope, name: item.name, kind: item.kind, width: item.box.width, ...exc });
        continue;
      }
      const measured = measuredWidthClass(item, tokens);
      byClass[measured] = (byClass[measured] ?? 0) + 1;
      const w = String(item.box.width);
      widths[w] = (widths[w] ?? 0) + 1;
    }
    for (const v of row.violations ?? []) {
      violations.push({ theme: row.theme, module: row.module, screen: row.screen, ...v });
      const m = /spread ([\d.]+)px/.exec(v.message);
      const spread = m ? Number(m[1]) : 0;
      if (v.rule === "align-start") maxStartSpread = Math.max(maxStartSpread, spread);
      else if (v.rule === "align-end") maxEndSpread = Math.max(maxEndSpread, spread);
      else if (v.rule === "label-column") maxLabelSpread = Math.max(maxLabelSpread, spread);
    }
  }
  return { byClass, widths, exceptions, violations, maxStartSpread: round(maxStartSpread), maxEndSpread: round(maxEndSpread), maxLabelSpread: round(maxLabelSpread) };
}

const round = (n) => Math.round(n * 100) / 100;
