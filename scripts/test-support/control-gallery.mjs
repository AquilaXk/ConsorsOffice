// The control gallery shared by the WebKit screenshot regression (`scripts/webkit-dom/control-gallery.mjs`) and the Node
// accessibility/component checks: one page with the combo, stepper, unit, colour, ribbon caret and menu controls.

export const CONTROL_GALLERY_ID = "eo-control-gallery";
export const CONTROL_GALLERY_TITLE_ID = "eo-control-gallery-title";

export const CONTROL_GALLERY_HTML = `<div id="${CONTROL_GALLERY_ID}" class="tool-dialog eo-control-gallery" role="dialog" aria-labelledby="${CONTROL_GALLERY_TITLE_ID}">
  <div class="dialog-wrap">
    <div class="dialog-title"><span id="${CONTROL_GALLERY_TITLE_ID}">컨트롤 갤러리</span></div>
    <div class="dialog-body">
      <div id="eo-control-gallery-grid" class="eo-control-gallery-grid">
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
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="stepper">
          <div class="dialog-section-title">스테퍼·단위</div>
          <div class="dialog-row">
            <label class="dialog-label" for="gallery-stepper">글자 크기</label>
            <input id="gallery-stepper" class="dialog-input" type="number" min="1" max="200" step="0.5" value="11" aria-label="글자 크기" />
            <span class="dialog-unit">pt</span>
            <label class="dialog-label" for="gallery-stepper-unit">너비</label>
            <input id="gallery-stepper-unit" class="dialog-input" type="number" min="0" max="500" step="1" value="120" aria-label="너비" data-unit-inside="true" />
            <span class="dialog-unit">mm</span>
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
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="caret">
          <div class="dialog-section-title">리본 캐럿</div>
          <div class="dialog-row">
            <button id="gallery-caret-btn" type="button" class="eo-ribbon-btn" aria-label="드롭다운 메뉴">
              <span class="eo-ribbon-btn-label">드롭다운</span>
              <span class="eo-ribbon-btn-caret"><span class="eo-chevron" aria-hidden="true"></span></span>
            </button>
            <button id="gallery-caret-btn-2" type="button" class="eo-ribbon-btn" aria-label="굵게">
              <span class="eo-ribbon-btn-label">굵게</span>
              <span class="eo-ribbon-caret"><span class="eo-chevron" aria-hidden="true"></span></span>
            </button>
            <span class="eo-home-inline-caret"><span class="eo-chevron" aria-hidden="true"></span></span>
          </div>
        </div>
        <div class="dialog-section eo-control-gallery-section" data-gallery-section="menu">
          <div class="dialog-section-title">메뉴</div>
          <button id="gallery-menu-trigger" type="button" class="menu-title" role="menuitem" aria-haspopup="menu" aria-expanded="true" aria-controls="gallery-menu" aria-label="보기 메뉴">보기</button>
          <div id="gallery-menu" class="context-menu" role="menu" aria-label="보기 메뉴">
            <button type="button" class="md-item" role="menuitem" tabindex="-1"><span class="md-label">열기…</span><span class="md-shortcut">Ctrl+O</span></button>
            <button type="button" class="md-item" role="menuitem" tabindex="-1"><span class="md-label">저장</span><span class="md-shortcut">Ctrl+S</span></button>
            <div class="md-sep" role="separator"></div>
            <button type="button" class="md-item" role="menuitemradio" aria-checked="true" tabindex="-1"><span class="md-label">밝게</span></button>
            <button type="button" class="md-item" role="menuitem" aria-disabled="true" tabindex="-1"><span class="md-label">인쇄</span><span class="md-shortcut">Ctrl+P</span></button>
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
  for (const section of root.querySelectorAll(".eo-control-gallery-section")) {
    section.style.cssText = "margin:0;padding:var(--space-4) var(--space-5);border:1px solid var(--ui-border-light);border-radius:var(--radius-sm);background:var(--ui-surface);min-width:0;";
  }
  for (const button of root.querySelectorAll(".eo-ribbon-btn")) {
    button.style.cssText = "height:32px;min-width:88px;padding:2px 12px;gap:2px;";
  }
  for (const frame of root.querySelectorAll(".eo-stepper")) {
    frame.style.width = "104px";
    if (!frame.querySelector(":scope > .dialog-unit")) continue;
    frame.style.gridTemplateColumns = "minmax(0, 1fr) auto var(--stepper-width)";
    frame.querySelector(":scope > .eo-stepper-buttons").style.gridArea = "1 / 3";
    const unit = frame.querySelector(":scope > .dialog-unit");
    unit.style.cssText = "grid-area:1 / 2;display:inline-flex;align-items:center;align-self:stretch;padding:0 var(--space-2);font-size:var(--font-size-xs);color:var(--ui-text-secondary);white-space:nowrap;pointer-events:none;";
  }
  const menu = document.getElementById("gallery-menu");
  if (menu) menu.style.cssText = "position:static;width:220px;min-width:0;box-shadow:var(--shadow-light);";
  const openSelect = document.getElementById("gallery-combo-open");
  globalThis.__CONSORSOFFICE_CUSTOM_SELECT__?.openCustomSelect?.(openSelect);
  const openRoot = openSelect?.parentElement;
  const openMenu = openRoot?.querySelector?.(".custom-select-menu");
  if (openRoot) openRoot.style.cssText = "display:inline-flex;flex-direction:column;align-items:stretch;height:auto;vertical-align:top;";
  if (openMenu) openMenu.style.cssText = "position:static;min-width:0;width:100%;margin-top:2px;box-shadow:var(--shadow-light);";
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
}
