// The control gallery shared by the WebKit screenshot regression (`scripts/webkit-dom/control-gallery.mjs`) and the Node
// accessibility/component checks: one page with the combo, stepper, unit, colour, ribbon caret and menu controls.

export const CONTROL_GALLERY_ID = "eo-control-gallery";
export const CONTROL_GALLERY_TITLE_ID = "eo-control-gallery-title";

export const CONTROL_GALLERY_HTML = `<div id="${CONTROL_GALLERY_ID}" class="tool-dialog eo-control-gallery" role="dialog" aria-labelledby="${CONTROL_GALLERY_TITLE_ID}">
  <div class="dialog-wrap">
    <div class="dialog-title"><span id="${CONTROL_GALLERY_TITLE_ID}">컨트롤 갤러리</span></div>
    <div class="dialog-body">
      <div id="eo-control-gallery-grid" class="eo-control-gallery-grid">
        <div class="eo-control-gallery-column">
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="combo">
          <div class="dialog-section-title">콤보</div>
          <div class="dialog-row">
            <label class="dialog-label" for="gallery-combo">글꼴</label>
            <select id="gallery-combo" class="dialog-select" aria-label="글꼴">
              <option value="malgun" selected>맑은 고딕</option>
              <option value="gulim">굴림</option>
              <option value="batang">바탕</option>
            </select>
          </div>
          <div class="dialog-row">
            <label class="dialog-label" for="gallery-combo-disabled">비활성</label>
            <select id="gallery-combo-disabled" class="dialog-select" aria-label="비활성 콤보" disabled>
              <option value="off" selected>사용 안 함</option>
              <option value="on">사용</option>
            </select>
          </div>
          <div class="dialog-row">
            <label class="dialog-label" for="gallery-combo-open">열림</label>
            <select id="gallery-combo-open" class="dialog-select" aria-label="열림 콤보">
              <option value="one" selected>보통</option>
              <option value="two">굵게</option>
              <option value="three">기울임꼴</option>
            </select>
          </div>
        </div>
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="color">
          <div class="dialog-section-title">색상</div>
          <div class="dialog-row">
            <span class="dialog-label">글꼴 색</span>
            <div id="gallery-color-host" class="sb-color-host dialog-color-host" data-color-auto="1">
              <button class="dialog-swatch" type="button" data-color-toggle aria-haspopup="true" aria-expanded="false" title="글꼴 색" aria-label="글꼴 색">
                <span class="dialog-swatch-chip" aria-hidden="true"></span>
                <span class="eo-chevron" aria-hidden="true"></span>
              </button>
              <input id="gallery-color-input" type="color" value="#1f2937" aria-label="글꼴 색" />
              <div id="gallery-color-palette" class="sb-hl-palette" hidden></div>
            </div>
            <span class="dialog-label">채우기 색</span>
            <div id="gallery-color-host-2" class="sb-color-host dialog-color-host" data-color-auto="1">
              <button class="dialog-swatch" type="button" data-color-toggle aria-haspopup="true" aria-expanded="false" title="채우기 색" aria-label="채우기 색">
                <span class="dialog-swatch-chip" aria-hidden="true"></span>
                <span class="eo-chevron" aria-hidden="true"></span>
              </button>
              <input id="gallery-color-input-2" type="color" value="#dbeafe" aria-label="채우기 색" />
              <div id="gallery-color-palette-2" class="sb-hl-palette" hidden></div>
            </div>
          </div>
        </div>
        </div>
        <div class="eo-control-gallery-column">
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="stepper">
          <div class="dialog-section-title">스테퍼·단위</div>
          <div class="dialog-row">
            <label class="dialog-label" for="gallery-stepper">글자 크기</label>
            <input id="gallery-stepper" class="dialog-input" type="number" min="1" max="200" step="0.5" value="11" aria-label="글자 크기" />
            <span class="dialog-unit">pt</span>
            <label class="dialog-label" for="gallery-stepper-unit">너비</label>
            <input id="gallery-stepper-unit" class="dialog-input" type="number" min="0" max="500" step="1" value="120" aria-label="너비" />
            <span class="dialog-unit">mm</span>
          </div>
        </div>
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="caret">
          <div class="dialog-section-title">리본 캐럿</div>
          <div class="dialog-row">
            <div class="eo-ribbon-tab-group" role="group" aria-label="리본 캐럿">
              <div class="eo-ribbon-tab-group-row">
                <button id="gallery-caret-btn" type="button" class="eo-ribbon-btn" aria-label="기호">
                  <span class="eo-ribbon-btn-icon" data-icon="symbols" aria-hidden="true"></span>
                  <span class="eo-ribbon-btn-label">기호</span>
                  <span class="eo-ribbon-btn-caret" aria-hidden="true"><span class="eo-chevron"></span></span>
                </button>
                <button id="gallery-caret-btn-2" type="button" class="eo-home-btn" aria-label="삽입">
                  <span class="eo-ribbon-btn-icon eo-home-btn-icon" data-icon="cell-insert" aria-hidden="true"></span>
                  <span class="eo-home-btn-label">삽입</span>
                  <span class="eo-ribbon-caret" aria-hidden="true"><span class="eo-chevron"></span></span>
                </button>
                <button id="gallery-caret-btn-3" type="button" class="eo-ribbon-btn eo-ribbon-btn-multiline" aria-label="페이지 번호">
                  <span class="eo-ribbon-btn-icon" data-icon="hash" aria-hidden="true"></span>
                  <span class="eo-ribbon-btn-label">페이지
번호</span>
                  <span class="eo-ribbon-btn-caret" aria-hidden="true"><span class="eo-chevron"></span></span>
                </button>
                <button id="gallery-caret-btn-4" type="button" class="eo-home-btn eo-home-btn-multiline" aria-label="조건부 서식">
                  <span class="eo-ribbon-btn-icon eo-home-btn-icon" data-icon="conditional-format" aria-hidden="true"></span>
                  <span class="eo-home-btn-label">조건부
서식</span>
                  <span class="eo-ribbon-caret" aria-hidden="true"><span class="eo-chevron"></span></span>
                </button>
              </div>
            </div>
          </div>
        </div>
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="menu">
          <div class="dialog-section-title">메뉴</div>
          <div class="menu-item open eo-control-gallery-menu-item">
            <button id="gallery-menu-trigger" type="button" class="menu-title" role="menuitem" aria-haspopup="menu" aria-expanded="true" aria-controls="gallery-menu" aria-label="보기 메뉴">보기</button>
            <div id="gallery-menu" class="menu-dropdown" role="menu" aria-label="보기 메뉴">
              <div class="md-item" role="menuitem" tabindex="-1"><span class="md-label">문서 개요…</span></div>
              <div class="md-sep" role="separator"></div>
              <div class="md-sub" role="menuitem" aria-haspopup="menu" aria-expanded="true" data-opening="1" tabindex="-1">
                <span class="md-label">테마</span>
                <span class="md-arrow md-caret" data-icon="chevron-right" aria-hidden="true"></span>
                <div class="md-sub-panel menu-dropdown md-submenu" role="menu" aria-label="테마">
                  <button type="button" class="md-item" role="menuitemradio" aria-checked="false" tabindex="-1"><span class="md-label">시스템 설정</span></button>
                  <button type="button" class="md-item" role="menuitemradio" aria-checked="true" tabindex="-1"><span class="md-label">밝게</span></button>
                  <button type="button" class="md-item" role="menuitemradio" aria-checked="false" tabindex="-1"><span class="md-label">어둡게</span></button>
                </div>
              </div>
              <div class="md-item" role="menuitem" tabindex="-1"><span class="md-label">밝게/어둡게 전환</span><span class="md-shortcut">Ctrl+Alt+D</span></div>
              <div class="md-sep" role="separator"></div>
              <div class="md-item" role="menuitem" aria-disabled="true" tabindex="-1"><span class="md-label">인쇄</span><span class="md-shortcut">Ctrl+P</span></div>
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  </div>
</div>`;

/** Places the gallery fixed over the app at a stable size for the screenshot and spreads its sections in two columns. */
export function layoutControlGallery(target) {
  const root = typeof target === "string" ? (globalThis.document?.getElementById(target) ?? null) : target;
  if (!root) return null;
  const document = root.ownerDocument;
  root.style.cssText = "position:fixed;left:16px;top:16px;width:900px;height:540px;margin:0;padding:0;background:var(--ui-bg);border:1px solid var(--ui-border-strong);color:var(--ui-text);font-family:var(--font-family-ui);z-index:2147483647;overflow:hidden;box-sizing:border-box;";
  const wrap = root.querySelector(".dialog-wrap");
  if (wrap) wrap.style.cssText = "display:flex;flex-direction:column;width:100%;height:100%;background:var(--ui-bg);border:1px solid var(--ui-border);";
  const title = root.querySelector(".dialog-title");
  if (title) title.style.cssText = "display:flex;align-items:center;height:var(--dialog-title-height);padding:var(--dialog-title-padding);border-bottom:1px solid var(--ui-border-subtle);font-size:var(--control-font-size);font-weight:700;";
  const body = root.querySelector(".dialog-body");
  if (body) body.style.cssText = "flex:1 1 auto;min-height:0;padding:var(--dialog-padding);overflow:hidden;";
  const grid = root.querySelector("#eo-control-gallery-grid");
  if (grid) grid.style.cssText = "display:grid;grid-template-columns:minmax(0, 1fr) minmax(0, 1fr);gap:var(--dialog-group-gap);align-items:start;";
  for (const column of root.querySelectorAll(".eo-control-gallery-column")) {
    column.style.cssText = "display:flex;flex-direction:column;gap:var(--dialog-group-gap);min-width:0;";
  }
  for (const section of root.querySelectorAll(".eo-control-gallery-section")) {
    section.style.cssText = "margin:0;padding:var(--space-4) var(--space-5);border:1px solid var(--ui-border-light);border-radius:var(--radius-sm);background:var(--ui-surface);min-width:0;";
  }
  for (const group of root.querySelectorAll(".eo-control-gallery-section .eo-ribbon-tab-group")) {
    group.style.cssText = "padding:0;border:0;";
  }
  for (const row of root.querySelectorAll(".eo-control-gallery-section .eo-ribbon-tab-group-row")) {
    row.style.cssText = "height:auto;align-items:center;gap:var(--space-2);";
  }
  for (const frame of root.querySelectorAll(".eo-stepper")) {
    frame.style.width = "calc(var(--control-unit-width) + var(--stepper-gap) + var(--stepper-width))";
  }
  const comboSection = root.querySelector('[data-gallery-section="combo"]');
  if (comboSection) comboSection.style.paddingBottom = "calc(var(--control-height-sm) * 4)";
  const menuItem = root.querySelector(".eo-control-gallery-menu-item");
  if (menuItem) menuItem.style.cssText = "display:flex;flex-direction:column;align-items:flex-start;height:auto;position:relative;gap:0;";
  const menu = document.getElementById("gallery-menu");
  if (menu) menu.style.cssText = "position:static;width:220px;min-width:0;max-height:none;overflow:visible;box-shadow:var(--shadow-light);";
  const openSelect = document.getElementById("gallery-combo-open");
  globalThis.__CONSORSOFFICE_CUSTOM_SELECT__?.openCustomSelect?.(openSelect);
  return root;
}

/** Adds the gallery to `document` (test pages and the Node DOM harness) and returns its root element. */
export function installControlGallery(document) {
  const old = document.getElementById(CONTROL_GALLERY_ID);
  if (old) old.parentNode?.removeChild(old);
  const holder = document.createElement("div");
  holder.innerHTML = CONTROL_GALLERY_HTML;
  const root = holder.firstElementChild;
  document.body.appendChild(root);
  return root;
}

/** Enhances the gallery controls with the app APIs, in the order the app uses. */
export function enhanceControlGallery(host, document) {
  host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document);
  host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(document);
  host.__CONSORSOFFICE_COLOR_PICKER__?.enhanceDialogColorPickers?.(document);
  host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document);
}

/** The one linear chevron-right path of ui/icons.js and the shared masks (PD-779). */
export const CHEVRON_RIGHT_PATH = "M9 5.5L15.5 12L9 18.5";

/**
 * Component check of the gallery markup: each ribbon split button has its icon slot, label and caret
 * chevron, and each `.md-sub` has a direct `.md-arrow` holding the common linear chevron-right icon.
 */
export function galleryStructureViolations(root) {
  const out = [];
  if (!root || typeof root.querySelectorAll !== "function") return ["gallery root is missing"];
  for (const button of root.querySelectorAll(".eo-ribbon-btn, .eo-home-btn")) {
    const id = button.id || button.getAttribute("aria-label") || "ribbon button";
    const icon = button.querySelector(":scope > .eo-ribbon-btn-icon, :scope > .eo-home-btn-icon");
    const label = button.querySelector(":scope > .eo-ribbon-btn-label, :scope > .eo-home-btn-label");
    const caret = button.querySelector(":scope > .eo-ribbon-btn-caret, :scope > .eo-ribbon-caret");
    if (!icon) out.push(`${id}: missing icon slot`);
    if (!label) out.push(`${id}: missing label`);
    if (!caret || !caret.querySelector(".eo-chevron")) out.push(`${id}: missing caret chevron`);
  }
  for (const sub of root.querySelectorAll(".md-sub")) {
    const name = sub.querySelector(":scope > .md-label")?.textContent?.trim() || "submenu";
    const arrow = sub.querySelector(":scope > .md-arrow");
    if (!arrow) {
      out.push(`${name}: missing .md-arrow`);
      continue;
    }
    const paths = [...arrow.querySelectorAll("svg path")].map((path) => path.getAttribute("d"));
    if (paths.length !== 1 || paths[0] !== CHEVRON_RIGHT_PATH) out.push(`${name}: arrow path is not the common chevron-right`);
  }
  return out;
}

/**
 * Component check of the ribbon split-button caret geometry (PD-779): the caret sits centred right under
 * its label, `gapPx` below the label bottom and inside the button. Each item is
 * `{ id, button:{left,right,bottom}, label:{cx,bottom}, caret:{top,bottom,left,right,cx} }`.
 */
export function caretGapViolations(items, gapPx, tolerance = 0.5) {
  const out = [];
  for (const item of items) {
    const { id, button, label, caret } = item;
    const gap = caret.top - label.bottom;
    if (Math.abs(gap - gapPx) > tolerance) out.push(`${id}: caret gap ${gap.toFixed(2)}px, expected ${gapPx}px`);
    if (Math.abs(caret.cx - label.cx) > tolerance) out.push(`${id}: caret centre ${caret.cx.toFixed(2)}px, label centre ${label.cx.toFixed(2)}px`);
    if (caret.left < button.left - tolerance || caret.right > button.right + tolerance) out.push(`${id}: caret outside button horizontally`);
    if (caret.bottom > button.bottom + tolerance) out.push(`${id}: caret below button bottom`);
  }
  return out;
}

/**
 * Component check of a menu submenu arrow (PD-779): the common linear chevron-right path, a fixed
 * `slotPx` square slot at the right end (inside the item's right padding), vertically centred. Each item is
 * `{ id, paths, arrow:{width,height,centerY,right}, sub:{centerY,right,paddingRight} }`.
 */
export function menuArrowGeometryViolations(items, { slotPx, path = CHEVRON_RIGHT_PATH, tolerance = 0.5 }) {
  const out = [];
  for (const item of items) {
    const { id, paths, arrow, sub } = item;
    if (paths.length !== 1 || paths[0] !== path) out.push(`${id}: arrow path ${JSON.stringify(paths)} is not the common chevron-right`);
    if (Math.abs(arrow.width - slotPx) > tolerance || Math.abs(arrow.height - slotPx) > tolerance) {
      out.push(`${id}: arrow slot ${arrow.width.toFixed(2)}x${arrow.height.toFixed(2)}px, expected ${slotPx}x${slotPx}px`);
    }
    if (Math.abs(arrow.centerY - sub.centerY) > tolerance) out.push(`${id}: arrow centre y ${arrow.centerY.toFixed(2)}px, submenu item centre y ${sub.centerY.toFixed(2)}px`);
    const rightGap = sub.right - arrow.right;
    if (Math.abs(rightGap - sub.paddingRight) > tolerance) out.push(`${id}: arrow right gap ${rightGap.toFixed(2)}px, expected padding ${sub.paddingRight.toFixed(2)}px`);
  }
  return out;
}
