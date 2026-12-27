# ConsorsOffice UI 디자인 기준 (PD-098)

ConsorsOffice는 자체 디자인 시스템을 두지 않습니다. 모든 창은 참조 앱이 쓰는 rhwp-studio 크롬을 기준으로 하며, 이 문서는 그 기준을 코드에서 지키는 규칙만 적습니다. 결정과 단계별 상태는 `docs/policy-decisions.md`의 PD-098입니다. Signature Lavender 팔레트와 Swift 시절의 설명은 폐기했습니다(Git 이력에 남아 있습니다).

## 1. 토큰

- `crates/consorsoffice-app/ui/tokens.css`가 색·글꼴·간격·반경·그림자 토큰의 유일한 정의입니다. 값은 rhwp-studio `src/styles/base.css`와 같습니다(`--ui-*`, `--accent-*`, `--doc-*`, `--focus-ring`, `--font-family-ui` 등). 라이트가 기본이고 다크는 `:root[data-theme-effective="dark"]`가 덮어씁니다.
- `styles.css`와 `shell.css`는 색을 `var(--…)`로만 씁니다. 리터럴 색, `--eo-*` 변수, `data-theme="…"` 선택자는 둘 수 없습니다(`test-webui-theme.mjs`가 검사).
- 문서 종이·공문서 서식·슬라이드 쇼처럼 테마와 무관한 고정 색은 `content.css`에만 둡니다. 종이(`#doc-editor`, `.slide-stage`, `.slide-thumb-preview`, `.pdf-page-card`)는 라이트 `--ui-*`·`--accent-*`와 `--color-*` 별칭을 `content.css`의 한 규칙에서 다시 선언해 어두운 테마에서도 밝게 유지됩니다. 별칭은 `:root`에서 이미 풀리므로 `--ui-*`만 다시 선언하면 다크 값이 새어 들어옵니다. 종이 안 컨트롤은 토큰만 읽으면 됩니다.

| 용도 | 토큰 |
| --- | --- |
| 창 배경 / 메뉴·도구 상자 배경 / 입력·패널 면 | `--ui-bg` / `--ui-bg-light` / `--ui-surface` |
| 글자 (본문 / 보조 / 설명 / 힌트) | `--ui-text` / `--ui-text-secondary` / `--ui-text-muted` / `--ui-text-hint` |
| 경계선 (기본 / 옅은 / 강한 / 구분) | `--ui-border` / `--ui-border-light` / `--ui-border-strong` / `--ui-border-subtle` |
| 호버 / 선택 / 열린 메뉴 | `--ui-hover` / `--ui-selected` / `--ui-menu-open` |
| 강조 (글자·선·호버) / 포커스 링 | `--accent-strong` / `--ui-primary-hover` / `--focus-ring` |
| 문서 작업 영역 / 종이 / 안내선 | `--doc-workspace` / `--doc-paper` / `--doc-guide-stroke` |
| 위험 / 경고 / 링크 | `--ui-danger` / `--ui-warning-*` / `--ui-link` |
| SHEET 선택·활성 머리글·활성 탭 | `--accent-sheet` / `--accent-sheet-strong` / `--accent-sheet-soft` / `--accent-sheet-line` / `--sheet-selection-fill` / `--sheet-selection-stroke` |
| SLIDE 썸네일 선택 테두리·번호 | `--accent-slide` / `--accent-slide-strong` / `--accent-slide-soft` |

대비 기준은 크롬 글자 4.5:1, 아이콘 3:1이며 테스트가 토큰 값으로 계산합니다. `--ui-text-hint`처럼 대비가 낮은 토큰은 작은 글자의 바탕 위에 쓰지 않습니다. 흰 글자와 `--ui-menu-open`이 4.2:1인 다크 테마에서는 열린 메뉴를 `--ui-selected` 바탕에 `--ui-text`로, 기본 버튼을 `--accent-strong` 바탕에 `--ui-bg` 글자로 그립니다. 라이트·다크 테마 모두에서 `--doc-guide-stroke`는 종이(`--doc-paper`) 위 4.5:1 이상을 유지합니다.

## 2. 테마

- 모드는 시스템 / 밝게 / 어둡게이며 기본은 시스템입니다. `ui/theme.js`가 `<head>`에서 동기로 `<html data-theme-mode data-theme-effective>`와 `color-scheme`을 적용하고, 선택을 `localStorage`의 `consorsoffice.theme-mode`에 저장하며, 시스템 모드일 때만 OS 변경을 따릅니다. 다른 창이 저장값을 바꾸면 `storage` 이벤트로 같은 모드를 따르고, 손상되거나 읽을 수 없는 저장값은 시스템으로 되돌립니다.
- 메뉴는 보기 > 테마 > (시스템 설정 / 밝게 / 어둡게) 라디오 항목(`data-theme-mode-choice`)입니다. Ctrl+Alt+D와 상단 버튼은 밝게/어둡게 전환(명시 선택)입니다.
- 한글 편집기(iframe)에는 같은 모드가 전달됩니다.

## 3. 글꼴·아이콘

- UI 글꼴은 `--font-family-ui`(`-apple-system, BlinkMacSystemFont, '맑은 고딕', 'Malgun Gothic', 'Segoe UI', sans-serif`). 문서용 글꼴은 OFL 번들(PD-081, PD-092)입니다.
- 아이콘은 `ui/icons.js`의 24x24 선 아이콘 한 벌(`currentColor`)을 기본으로 씁니다. 예외로 클립보드·서식복사와 SLIDE 애니메이션 효과 갤러리 타일은 참조 화면의 그림 아이콘을 클린룸 다색 픽토그램으로 그리며, 색은 해당 SVG 안에만 둡니다(PD-513 초안). 리본·도구줄·상황 메뉴에서 참조 화면과 1:1로 맞춘 아이콘도 `COLOR_ICONS` 레이어를 쓰며, 강조 채움은 SVG 안의 고정 색, 중립 선은 기존 `--ui-text`·`--ui-text-muted` 토큰으로 그립니다(PD-514 초안). 이모지·화살표·도형 문자를 아이콘 대용으로 쓰지 않고, 아이콘만 있는 컨트롤은 `aria-label`을 갖습니다.
- 드롭다운 화살표(콤보, 색 선택 단추, 이름 상자, 필터 단추)는 글자가 아니라 자체 24x24 선형 `chevron-down` SVG 마스크입니다(`.eo-chevron`, `toolbar.css`, PD-377, PD-475). 콤보 캐럿도 같은 단일 `chevron-down`을 쓰며 위·아래 쌍 쉐브론을 두지 않습니다(PD-779). 숫자 칸 옆 스테퍼는 참조 스테퍼와 같은 20×24 둥근 회색 상자(`--stepper-radius` 6px, `--stepper-fill-bg` #ebebeb·다크 #434343)에 1px 가로 구분선(`--stepper-divider-color` #cbcbcb·#636363)과 12×7 위·아래 쉐브론 마스크(`--stepper-up-mask`/`--stepper-down-mask`, `--stepper-glyph-width` 12px·`--stepper-glyph-height` 7px)를 두고 입력 상자와 `--stepper-gap` 8px 간격으로 같은 24px 높이에 맞춥니다(PD-779). 글자 화살표(`▸ ▾ → ‹ ›` 등)는 `▾`도 예외 없이 `scripts/test-design-guard.mjs`가 막고(`SANCTIONED_CARETS`는 비어 있습니다), CSS `content`의 `"\25BE"` 같은 이스케이프도 같이 봅니다. 체크·라디오 메뉴 항목은 글리프 없이 참조 앱처럼 `aria-checked="true"`에 `.md-item.active`와 같은 바탕·글자색(`--ui-selected`, `--color-primary-dark`)을 씁니다.
- 포커스는 어디서나 `--color-focus-border` 1px 윤곽을 안쪽에 그립니다(`styles.css`의 `:focus-visible`, rhwp-studio `.sb-btn:focus-visible`). 컨트롤마다 따로 링을 만들지 않습니다(메뉴 항목·홈 화면처럼 참조 앱이 따로 정한 곳 제외).
- 색 선택은 `ui/color-picker.js`(팔레트 + 최근 색 + 숨긴 네이티브 입력)를 씁니다. 대화상자나 `#board-style-bar`(`board-style-bar.js`, `.sb-color-host.dialog-color-host` + `.dialog-swatch`)에서도 보이는 `<input type="color">`는 두지 않습니다.

## 4. 창 구성 (현재, 단계적으로 참조 앱 구조로 이동 중)

문서 하나가 창 하나입니다(PD-088). 시작 창도 같은 크기의 일반 창이고 참조 앱의 홈 화면(`home-screen.js`, `home.css`)을 보여 줍니다. DOC·SHEET·SLIDE 편집 창은 `ribbon-chrome.js`가 켜는 공통 상단 크롬(`#eo-titlebar` 38px + `#eo-ribbon-tabs` 32px + 80pt 리본 = 150px)을 쓰고 탭 목록만 모듈별로 다릅니다. 타이틀바 왼쪽은 빠른 실행, 가운데는 파일명, 오른쪽은 코파일럿·명령 검색·테마 순서이고 새 릴리스가 있을 때만 맨 앞에 업데이트 버튼(`.update-pill`, PD-509·PD-510)이 붙습니다. 업데이트 버튼은 평소 "업데이트 설치", 호버·키보드 포커스에서 "설치하고 다시 시작"을 보이며 두 라벨 폭을 미리 확보해 타이틀바가 움직이지 않습니다. 활성 탭 아래 막대는 25×3px이며 색은 단일 `--accent-primary` 토큰입니다. 치수는 `tokens.css`의 `--ribbon-*`, 아이콘 크기 단계는 `--icon-size-*` 토큰으로 정합니다. 홈 탭은 `ribbon-home.js`가 기존 도구줄과 명령을 80pt 리본 안으로 재배치합니다. DOC는 둘째 도구줄을 숨기고 한 밴드 2행으로 구성합니다(PD-517). 왼쪽 클립보드는 붙여넣기 큰 단추와 잘라내기·복사·서식복사 세로 3행, 글꼴·단락 그룹은 라벨 없는 아이콘 2행, 오른쪽 스타일 갤러리는 65×62px 타일 6개(미리보기·이름 글자 11px, 제목 스타일은 굵게·기울임꼴로 구분)와 스크롤 열, 맨 오른쪽 30px 스트립에는 맞춤법 및 문법 검사·번역·리본 접기 단추를 둡니다. 글꼴 상자 157×24px·크기 상자 70×24px(값+`pt`와 스테퍼)·A+/A-는 그대로 두고, 리본을 접으면 `app.dataset.eoRibbonCollapsed`로 밴드를 숨기고 펼치기 단추를 띄웁니다. SHEET는 글꼴 157×24px·크기 콤보 48×24px·표시 형식 콤보 114×24px·B/I/U·셀 병합·조건부 서식·정렬을 둡니다. SLIDE는 글꼴·크기·문자 서식·줄 간격·텍스트 방향·순서 단추와 도형 갤러리 2줄을 둡니다. 치수는 `--ribbon-home-*`, 갤러리는 `--ribbon-gallery-*` 토큰을 쓰고 색은 3모드 테마 토큰만 씁니다. 나머지 탭은 기존 명령을 호출하는 리본 그룹을 보여 주며, SLIDE 디자인·화면 전환·애니메이션 탭은 리본 갤러리와 지속 시간·지연 입력을 더한다(PD-501). 테마는 398×67 스트립과 396×152 6×2 팝업으로 테마 이름·미리보기 12종을 보여 주고 타일 클릭으로 즉시 적용하며, 세부 옵션 대화상자는 머리글 설정 단추로 연다(PD-547). `파일` 탭은 전체 화면 백스테이지(`#eo-file-backstage`)를 엽니다(PD-504). 한글 창은 rhwp 도구모음 하나만 보이고, Pages·PDF·BASE·BOARD·홈 창은 기존 메뉴 줄과 도구줄을 그대로 씁니다(PD-098 10항·PD-500). 폭이 넓은 도구줄(`#icon-toolbar`, `#sheet-table-bar`, `#board-toolbar`)은 `.tb-scroll-viewport`/`.tb-scroll-track`/`.tb-scroll-nav`(`«`/`»`, `toolbar-scroll.js`)로 단일 행 스크롤을 제공합니다. 페이지 문서(`eoDocFlavor="pages"`)에서는 공유 토큰과 기존 컨트롤(`.pages-insp-tab`, `.custom-select`, `.eo-glyph-btn`)로 구성한 오른쪽 `#pages-inspector`(`텍스트`/`문서` 탭)를 표시합니다. 정적·동적 도구 대화상자(`#export-dialog`, `#base-import-dialog`, `#sheet-size-dialog` 등)는 `.tool-dialog` 안에 `.dialog-wrap/.dialog-title/.dialog-body/.dialog-footer` 규칙과 `enableDialogDrag`/`enableDialogKeys`, 단일 줄 `.dialog-label`, 테두리 중첩 없는 `.custom-select` 구조를 따릅니다.

## 4-1. 화면에는 설명 문장을 두지 않는다 (QA 2026-11-12, "참조 앱과 같게"보다 우선)

버튼·메뉴·필드 이름 같은 기능 라벨, "최근 문서" 같은 구역 제목, 상태·오류 메시지("열기 실패: …", "일치 3/10")만 화면에 둡니다. 사용법을 알려 주거나 기능을 풀어 쓰는 문장(홈 제목·부제, 끌어다 놓기 안내, 빈 상태 안내, 대화상자 안내 줄, 입력란 안내 문구, 긴 툴팁)은 넣지 않습니다. 툴팁(`title`)은 기능 이름과 단축키만 씁니다. 빈 상태는 빈 작업 영역과 비활성 도구줄로 보입니다. `scripts/test-webui-no-explanations.mjs`가 홈 화면·정적/동적 생성 대화상자(`#base-import-dialog`, `#export-dialog` 등)·빈 화면에 문장형 요소가 다시 들어오는 것을 막습니다.

## 4-2. 대화상자 부품 키트 (PD-375, PD-477)

대화상자는 아래 클래스만 쓰고, 크기는 `tokens.css`의 토큰으로만 적습니다. 구조와 색은 참조 앱의 `dialogs.css`(표의 줄 번호)를 따르고, 크기(높이·글자·안쪽 여백·간격·모서리·테두리 두께)는 ConsorsOffice 콤팩트 데스크톱 컨트롤 규격(4-3, PD-378, PD-477)을 따릅니다. 키트에 없는 컨트롤 클래스(콤보·스핀·목록·탭·단추·색 선택 같은 새 부품)는 이 표에 PD 번호와 함께 한 줄을 먼저 올린 뒤에 씁니다. `scripts/test-design-guard.mjs`가 index.html의 `<dialog>`에서, `scripts/webkit-dom/dialogs.mjs`가 열린 대화상자(스크립트가 만든 요소 포함)에서 이를 확인합니다. 키트 전에 만든 클래스와 리터럴 px는 `scripts/design-guard-known.mjs`에 있고 그 목록은 줄이기만 합니다.

| 클래스 | 부품 | 크기 (토큰) | 참조 앱 | 콤팩트 규격 | PD |
| --- | --- | --- | --- | --- | --- |
| `.tool-dialog` `.dialog-wrap` | 창 틀 | 폭은 창마다, 글자 `--font-size-base` | dialogs.css 17-24 | 글자 12px | PD-098, PD-378 |
| `.dialog-title` `.dialog-close` | 제목 줄(끌어서 이동)과 닫기 | 높이 `--dialog-title-height`, 좌우 안쪽 `--dialog-title-padding`, 글자 `--control-font-size` 굵게, 닫기 `--control-height-sm` 정사각 | dialogs.css 26-54 | 높이 24px, 글자 12px | PD-098, PD-378 |
| `.dialog-body` `.dialog-section` `.dialog-section-title` | 본문, 묶음 틀 | 본문 안쪽 `--dialog-padding`, 묶음 안쪽 `--space-5` `--space-6`, 묶음 제목 `--font-size-sm` | dialogs.css 56-108 | 묶음 사이 `--dialog-group-gap` 8px | PD-098, PD-378 |
| `.dialog-row` `.dialog-stack` | 한 줄(라벨과 컨트롤), 세로 쌓기 | 간격 `--dialog-gap`, 줄 아래 `--dialog-row-gap`, 세로 가운데 맞춤 | dialogs.css 110-119 | 열 간격 8px, 줄 간격 12px | PD-098, PD-378 |
| `.dialog-label` | 라벨 | 글자 `--font-size-sm`, 최소 폭 `--dialog-label-min-width`, 찾기류 열은 `--dialog-label-width`, 오른쪽 맞춤, 칸 위 라벨은 글자 위 `--label-top-to-text`·아래 `--label-bottom-to-text` | dialogs.css 121-126, find-dialog.css 36-38 | 글자 12px, 위 4px, 아래 5px | PD-098, PD-378 |
| `.dialog-input` `.dialog-text-input` | 숫자·글 입력 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 좌우 안쪽 `--control-padding-x`, 테두리 `--control-border-width`, 모서리 `--control-radius` | dialogs.css 128-146·634-646, find-dialog.css 42-47 | 높이 24px, 글자 12px, 글자 시작 9px, 테두리 1px, 모서리 2px | PD-098, PD-378 |
| `.dialog-select` `.sb-combo` `.native-select-hidden` `.custom-select` `.custom-select-trigger` `.custom-select-value` `.custom-select-arrow` `.custom-select-sizer` `.custom-select-menu` `.custom-select-option` `.custom-select-group` | 콤보(`ui/custom-select.js`가 `<select class="dialog-select">`를 `.custom-select`로 바꾸고 원래 요소는 `.native-select-hidden`) | 높이 `--control-height-sm`, 글자 `--control-font-size`, 글자 시작 `--control-padding-x`, 쉐브론 칸 `--chevron-slot`과 끝 안쪽 `--picker-padding-end`, 글자와 쉐브론 `--picker-text-gap`, 콤보 캐럿은 toolbar.css 공통 단일 선형 chevron-down(`--chevron-glyph-sm` 12px), 화살표 칸의 구분선은 없고 쉐브론만 | dialogs.css 154-169 | 높이 24px, 글자 12px, 글자 시작 9px, 쉐브론 칸 16px, 끝 5.5px, 글자와 쉐브론 5px | PD-098, PD-377, PD-378, PD-779 |
| `.dialog-checkbox` `.dialog-radio-group` `.dialog-icon-radio-group` `.icon-radio-card` `.icon-radio-icon` `.icon-radio-input` `.icon-radio-text` | 체크·라디오(`input[type="checkbox"]`·`[type="radio"]`는 전부 `shell.css`의 한 규칙)와 아이콘 라디오 카드 | 글자 `--control-font-size`, 상자 `--checkbox-size`, 테두리 `--checkbox-border-width`, 모서리 `--checkbox-radius`, 글자와 상자 `--checkbox-label-gap`, 카드 간격 `--space-3`·안쪽 `--space-3` `--space-4`·글자 `--font-size-xs` | dialogs.css 176-193·572-584 | 상자 12px, 테두리 2px, 모서리 2px, 글자와 상자 9px | PD-098, PD-378, PD-383 |
| `.dialog-unit` | 단위 표기 | 글자 `--font-size-xs` | dialogs.css 171-174 | 글자 11px | PD-098, PD-378 |
| `.dialog-swatch` `.dialog-swatch-chip` `.dialog-color-host` `.sb-color-host` `.eo-color-input` `.eo-color-palette` `.sb-hl-palette` `.sb-hl-palette-row` `.sb-hl-palette-actions` `.sb-hl-swatch` | 색 선택(`ui/color-picker.js`) | 높이 `--control-height-sm`, 콤보와 같은 안쪽 | toolbar.css 팔레트 | 콤보와 같음 | PD-098, PD-378 |
| `.dialog-btn-group` | 붙은 단추 묶음 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 끝 모서리 `--control-radius` | dialogs.css 586-624 | 높이 24px, 글자 12px | PD-098, PD-378 |
| `.dialog-footer` `.dialog-btn` `.dialog-btn-primary` | 아래 단추 줄 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 안쪽 `--button-padding-x`, 테두리 `--button-border-width`, 모서리 `--button-radius`, 단추 간격 `--dialog-button-gap` | dialogs.css 195-238 | 높이 24px, 글자 12px, 안쪽 12px, 테두리 1px, 모서리 2px, 간격 12px | PD-098, PD-378 |
| `.dialog-tabs` `.dialog-tab` `.dialog-tab-panel` | 탭 | 높이 `--dialog-tab-height`, 좌우 안쪽 `--dialog-tab-padding-x`, 글자 `--control-font-size` | dialogs.css 530-570 | 촘촘한 탭: 높이 24px, 시작 12px, 글자 12px | PD-098, PD-378 |
| `.dialog-list` | 목록 상자 | 글자 `--font-size-sm`, 행 안쪽 `--list-row-padding-y` `--list-row-padding-x` | style-dialog.css 30-50 | 글자 12px | PD-098, PD-378 |
| `.dialog-grid` `.dialog-grid-wide` `.dialog-field` `.dialog-swatch-text` | 라벨·칸·라벨·칸·단위 열 격자와 칸이 셀을 채우는 폭, 색 단추의 이름 | 간격 `--dialog-row-gap` `--dialog-gap`, 글자 `--font-size-sm`, 미리 보기 `--dialog-preview-height` | char-shape-dialog.css 4-31 | 줄 간격 12px, 열 간격 8px | PD-376, PD-378 |
| `.eo-stepper` `.eo-stepper-input` `.eo-stepper-buttons` `.eo-stepper-button` `.eo-chevron` `.eo-chevron-up` | 숫자 칸(`ui/number-stepper.js` 자체 구현이 모든 `input[type="number"]`를 `.eo-stepper`로 감싸고, 칸의 클래스는 상자가 이어받는다)과 드롭다운의 선형 쉐브론, 참조 스테퍼의 둥근 상자와 위·아래 쉐브론. 칸 바로 뒤의 단위 표시(`.dialog-unit`)는 플래그 없이 입력 상자 안으로 들어가고, 스테퍼 상자는 입력 상자와 8px 간격의 별도 상자다 | 칸 높이는 칸 그대로(`--control-height-sm`), 단위 포함 입력 칸 최소 폭 `--control-unit-width`, 스테퍼 폭 `--stepper-width` 20px·간격 `--stepper-gap` 8px·모서리 `--stepper-radius` 6px, 글리프 `--stepper-glyph-width` 12px×`--stepper-glyph-height` 7px 쉐브론 마스크, 스테퍼 바탕 `--stepper-fill-bg` #ebebeb·다크 #434343, 구분선 `--stepper-divider-width` 1px·`--stepper-divider-color` #cbcbcb·#636363, 글리프 색 `--stepper-glyph-color` #767676·#aaaaaa, 글자 안쪽 `--control-padding-x`, 숫자 오른쪽 정렬 `tabular-nums` | 공통 CSS Grid 스텝퍼(`shell.css`, `toolbar.css`)·자체 `number-stepper.js`·스테퍼 쉐브론 마스크 | 높이 24px, 단위 칸 최소 88px, 스테퍼 상자 20px×24px, 간격 8px, 모서리 6px, 구분선 1px, 글리프 12px×7px, 글자 시작 9px, 입력 테두리 1px | PD-377, PD-378, PD-475, PD-477, PD-779 |
| `.slide-wa-grid` `.sheet-table-swatch` | WordArt 스타일 격자(5열)와 표 스타일 5x5 견본 미리 보기 | 간격 `--space-3`, 칸 안쪽 `--space-2` (표 스타일 견본은 그림 크기로 `DRAWN_SIZES` 예외) | 없음(참조 앱에 같은 갤러리 없음) | 해당 없음 | PD-383, PD-389, PD-408, PD-411 |
| `.slide-select-row` `.slide-select-name` `.slide-select-eye` | 선택 창의 개체 줄(눈 단추와 이름) | 간격 `--space-3`, 눈 단추 안쪽 `--space-1`, 글자는 `.dialog-list`의 `--font-size-sm` | 없음(참조 앱의 선택 창은 옆 창) | 해당 없음 | PD-445 |
| `.cp-input-wrap` `.cmd-input` `.cp-input` `.cp-list` | 명령 팔레트 오버레이 입력 칸과 명령 목록 | 높이 `--control-height-sm`, 글자 `--font-size-sm`, 입력 래퍼 안쪽 `--space-5` `--space-6` | 명령 팔레트(참조 앱 셸 오버레이) | 높이 24px, 글자 12px | PD-098, PD-378, PD-383 |
| `.dialog-status-row` `.dialog-status` `.dialog-pdf-note` | 상태·주석 줄 | 최소 높이 `--dialog-status-height`, 글자 `--font-size-sm` | find-dialog.css 59-68, dialogs.css 249-275 | 글자 12px | PD-098, PD-378 |
| `.slide-select-toolbar` `.slide-select-body` `.slide-select-move` `.slide-select-all` `.slide-select-arrow` `.slide-select-list` `.slide-anim-list` `.open-pwd-input` `.open-pwd-btn` | 선택 창·애니메이션 창의 상단 도구줄과 목록, 문서 암호 열기 입력·단추 | 간격 `--modal-select-toolbar-gap` `--modal-anim-toolbar-gap`, 목록 높이 `--modal-select-list-height` `--modal-anim-list-height`, 단추 폭 `--modal-select-all-width` `--modal-select-arrow-width` `--modal-anim-play-width` `--modal-anim-arrow-width`, 글자 `--control-font-size` | 선택 창 384×467·애니메이션 창 367×272·문서 암호 열기 380×152 | 높이 24px, 글자 12px | PD-602 |

| `.slide-cols-row` `.hwp-zoom-label` `.hwp-zoom-field` `.hwp-zoom-box` `.hwp-zoom-unit` `.hwp-nn-heading` `.hwp-nn-kind` `.hwp-nn-label` `.hwp-nn-field` `.hwp-stepper` | 슬라이드 열 대화상자 두 줄과 한글 화면 확대/축소·새 번호로 시작 대화상자의 입력·증감 버튼 | 폭 `--modal-cols-dialog-width`·높이 `--modal-cols-dialog-height`, 입력 폭 `--modal-cols-spacing-width`, 단위 `--font-size-xs`, 글자 `--font-size-base` | 없음(열은 MS Office 365 기준), 한글 참조 창 230×152·230×202 | 높이 24px, 글자 12px | PD-609 |

| `.hwp-tc-label` `.hwp-tc-input` `.hwp-rc-count-label` `.hwp-rc-count-field` `.hwp-rc-choice` `.hwp-rc-caption` `.hwp-rd-choice` `.hwp-rd-caption` `.hwp-stepper` | 한글 표 만들기·줄/칸 추가하기·줄/칸 지우기 대화상자의 입력·증감 버튼·방향 타일 | 참조 창 242×178·289×399·186×214, 입력 66/69×24, 타일 52×52·40×40, 글자 `--font-size-base`, 버튼 50×24 | 없음(한글 참조 창) | 높이 24px, 글자 12px | PD-613 |
| `.sheet-fmt-kind-list` `.sheet-fmt-kind-item` | 셀 서식 표시 형식의 범주 목록 상자와 항목 | 높이 232px, 글자 `--control-font-size`, 선택 바탕 `--ui-selected` | 없음(참조 셀 서식 대화상자 그림) | 글자 12px | PD-516 |
| `.sheet-fmt-format-list` | 셀 서식 표시 형식의 보기 안 형식 목록 | 높이 100%, 글자 `--font-size-sm`, 테두리 없음 | 없음(참조 셀 서식 대화상자 그림) | 글자 12px | PD-516 |
| `.sheet-fmt-align-grid` | 셀 서식 맞춤 탭의 가로·들여쓰기·세로 열 격자 | 열 간격 `--space-4`, 줄 간격 `--space-3` | 없음(참조 셀 서식 맞춤 탭 그림) | 컨트롤 높이 24px | PD-516 |
| `.doc-preset-choice` `.doc-edge-mark` `.sheet-edge-mark` `.doc-line-style` | 테두리·음영 대화상자의 SVG 프리셋 단추, 가장자리 토글 단추, 선 스타일 미리 보기 콤보 | 프리셋 `--border-preset-size`·안쪽 `--border-preset-padding`·아이콘 `--border-preset-icon-size`, 가장자리 `--border-edge-size`·아이콘 `--border-edge-icon-size`, 시트 가장자리 `--border-sheet-edge-size`·아이콘 `--border-sheet-edge-icon-size`, 선 아이콘 `--border-line-icon-width`·`--border-line-icon-height`·왼쪽 `--border-line-picker-padding-left` | 참조 테두리 및 음영 대화상자 | 미리 보기 `--border-preview-doc`·`--border-preview-hwp`·`--border-preview-sheet-width`·`--border-preview-sheet-height`, 본문 높이 `--border-dialog-height` | PD-576 |
| `.doc-border-option-dialog` `.doc-page-border-option-dialog` `.doc-option-fields` `.doc-page-option-fields` `.hwp-border-pane` `.hwp-shade-pane` `.hwp-gradient-area` `.eo-option-icon` | 테두리·페이지 테두리 옵션 창, 옵션 필드 격자, 한글 셀 테두리/배경 묶음, 콤보 아이콘 칸 | 창 폭 `--border-option-dialog-width`, 높이 `--border-option-dialog-height`, 선 아이콘 `--border-doc-icon-width`·`--border-doc-icon-height`, 두께 아이콘 `--border-width-icon-width`·`--border-width-icon-height`, 시트 아이콘 `--border-sheet-icon-width`·`--border-sheet-icon-height`, 무늬 아이콘 `--border-hwp-pattern-icon-width`·`--border-hwp-pattern-icon-height`, 한글 들여쓰기 `--border-hwp-indent`, 음영 안쪽 `--border-shade-inset` | 참조 테두리 및 음영·한글 테두리 및 배경 대화상자 | 창 높이 `--border-dialog-window-height`·`--border-dialog-window-height-hwp`, 본문 높이 `--border-dialog-height-hwp`, 가장자리 `--border-edge-hwp` | PD-591 |

| `.doc-inspect-jump-btn` | 문서 검사 결과 줄의 `이동` 단추(기존 단추 모양 유지) | 높이 `--control-height-sm`, 글자 `--control-font-size`, 좌우 안쪽 `--control-padding-x` | 없음(MS Office 365 문서 검사 결과 목록) | 단추 높이 24px, 글자 12px | PD-614 |

| `.sheet-filter-list` | 필터 패널의 값 목록 상자(가상 행) | 글자 `--font-size-sm`, 높이 `--sheet-filter-panel-list-height`, 테두리 `--control-border-width` | 없음(참조 필터 패널 목록 상자) | 글자 12px, 행 22px | PD-615 |

한 줄(`.dialog-row`, `.dialog-footer`, `.dialog-btn-group`) 안의 컨트롤은 높이와 위쪽 위치가 같고, 높이는 `--control-height-*`(24px 하나), 글자 크기는 `--control-font-size*`(12px 하나)입니다(라벨은 제외). 열린 대화상자의 어떤 상자도 내용이 넘쳐 잘리지 않습니다.

- **모달 전수 매칭 배치 7(PD-889)**: 문서 창의 날짜 및 시간(`#doc-datetime-dialog`, 창 480×422·제목 32·내용 480×390, 형식 목록 (20,45) 219×281, 언어/달력 종류 콤보 (264,41)/(264,94) 196×24, 아래 단추 `취소` (226,346)·`확인` (308,346) 70×24·`기본값...` (390,346) 70×24)과 각주 및 미주(`#doc-note-dialog`, 창 315×252·제목 32·내용 315×220, `서식` (18,26) 26.5×16과 구획선 (58.5,31.5) 236.5×5, 라디오 (36,52)/(118,52) 70×16, 라벨 (34,78/104/130) 108×16, 콤보 (148,74/126) 147×24, 시작 번호 입력 (148,100) 119×24 + 스테퍼 (275,100) 20×24 간격 8, 아래 단추 (125/185/245,176) 50×24 간격 10)는 `tokens.css`의 `--modal-dt-*`·`--modal-nt-*` 좌표·치수 토큰과 기존 부품 키트 클래스만 쓴다. PD-779 재작업으로 콤보 쉐브론은 toolbar.css 공통 단일 선형 chevron-down(12px), 스테퍼는 참조 실측 20×24 둥근 회색 상자와 12×7 위·아래 쉐브론 두 단추(입력 상자와 8px 간격), 단추 높이는 `--control-height-sm` 24px를 쓰고, 147px 콤보의 가장 긴 선택지가 잘리지 않도록 오른쪽 안쪽만 `--space-2` 4px로 둔다. 색·글꼴은 4-3 콤팩트 토큰을 유지한다.

## 4-3. 컨트롤 크기표: ConsorsOffice 콤팩트 데스크톱 규격 (PD-378, PD-477)

대화상자·스타일 바·도구줄의 모든 컨트롤은 높이 24px, 글자 12px, 테두리 1px, 모서리 2px를 기준으로 한 ConsorsOffice 자체 콤팩트 데스크톱 크기표(`tokens.css`)를 따릅니다. 색은 앱 토큰 그대로(가족 룩)를 유지하고, 아래 "측정" 열은 열린 화면을 WebKit에서 2x로 잰 값입니다.

| 요소 | 토큰 | 기준값 | 산출·규칙 | 측정 |
| --- | --- | --- | --- | --- |
| 칸·콤보·단추 높이 | `--control-height-sm` | 24px | 기본 컨트롤 높이 | 24px |
| 컨트롤 글자 | `--control-font-size` | 12px | 데스크톱 UI 본문 크기 | 12px |
| 글자 시작(왼쪽 안쪽) | `--control-padding-x` | 9px | 10px - 테두리 1px | 9px |
| 칸 테두리 두께 | `--control-border-width` | 1px | 단일 1px 프레임 | 1px |
| 칸 모서리 | `--control-radius` | 2px | 앱 크롬 직각 모서리 | 2px |
| 컨트롤 높이 단계 | `--control-height-md` `--control-height-lg` | 28px / 32px | sm 24px 위 중·대형 컨트롤 높이 | 28px / 32px |
| 쉐브론 글리프 크기 | `--chevron-glyph-sm` `--chevron-glyph-md` | 12px / 16px | 24 viewBox 선형 쉐브론, 24px 컨트롤은 sm | 12px / 16px |
| 쉐브론 칸 폭 | `--chevron-slot` | 16px | 콤보 오른쪽 쉐브론 열 | 16px |
| 콤보 캐럿 | `--chevron-glyph-sm` | 12px | toolbar.css 공통 단일 선형 chevron-down, 위·아래 쌍 쉐브론 금지 | 12px |
| 콤보 끝 안쪽(쉐브론 오른쪽) | `--picker-padding-end` | 5.5px | 오른쪽 프레임 여백(쉐브론 칸 중심 14.5px) | 5.5px |
| 콤보 글자와 쉐브론 사이 | `--picker-text-gap` | 5px | 글자·아이콘 최소 간격 | 5px |
| 단위 포함 칸 최소 폭 | `--control-unit-width` | 88px | 값·단위 입력 상자 최소 폭(스테퍼 20px와 8px 간격을 더한 외곽 최소 폭은 calc로 계산) | 88px |
| 컨트롤 너비 단계 | `--control-width-sm` `--control-width-md` `--control-width-lg` `--control-width-full` | 88px / 136px / 200px / 100% | 짧은 숫자·단위(sm 88px), 중간 콤보(md 136px), 넓은 선택(lg 200px), 긴 텍스트·목록(full 100%) (PD-997) | 88px / 136px / 200px |
| 대화상자 라벨 열 | `--dialog-label-col-width` | 125px | 고정 라벨 열 기준 폭 (PD-997) | 125px |
| 스텝퍼 상자 폭 | `--stepper-width` | 20px | 입력 상자와 분리된 오른쪽 스테퍼 열 폭 | 20px |
| 스텝퍼 입력 간격 | `--stepper-gap` | 8px | 입력 상자 오른쪽 끝에서 스테퍼 상자 왼쪽 끝까지 | 8px |
| 스텝퍼 모서리 | `--stepper-radius` | 6px | 스테퍼 둥근 상자 모서리 반경 | 6px |
| 스텝퍼 글리프 | `--stepper-glyph-width` `--stepper-glyph-height` `--stepper-glyph-offset-x` `--stepper-glyph-offset-y` | 12px / 7px / 0.2px / 0.15px | 12×7 쉐브론 마스크 상자와 픽셀 정렬 오프셋(위·아래 중심 6px·18px) | 12px / 7px |
| 스텝퍼 구분선 | `--stepper-divider-width` `--stepper-divider-color` | 1px / #cbcbcb | 두 12px 단추 사이 가로선, 다크 모드 값은 `tokens.css`의 어두운 테마 토큰 | 1px / rgb(203, 203, 203) |
| 스텝퍼 채움 바탕 | `--stepper-fill-bg` `--stepper-fill-bg-hover` `--stepper-fill-bg-disabled` | #ebebeb / #e0e0e0 / #ebebeb | 기본 #ebebeb / 호버 #e0e0e0 / 비활성 #ebebeb, 다크 모드 값은 `tokens.css`의 어두운 테마 토큰 | rgb(235, 235, 235) / rgb(224, 224, 224) / rgb(235, 235, 235) |
| 스텝퍼 글리프 색 | `--stepper-glyph-color` | #767676 | 비활성 창 기준 라이트 #767676, 다크 모드 값은 `tokens.css`의 어두운 테마 토큰 | rgb(118, 118, 118) |
| 스텝퍼 칸 간격·구분선 | (별도 상자, 1px 가운데 구분선) | 8px 간격, 1px 구분선 | 입력 상자 오른쪽 8px 뒤 별도 스테퍼 상자, 단추 두 칸은 정확히 12px씩이고 가로 구분선은 상자 세로 가운데(y12)에 1px | 입력 8px 옆, 단추 칸 12px, 구분선 1px |
| 체크·라디오 상자 | `--checkbox-size` | 12px | 정사각/원형 지시기 크기 | 12px |
| 체크·라디오 테두리 | `--checkbox-border-width` | 2px | 외곽선 두께 | 2px |
| 체크 상자 모서리 | `--checkbox-radius` | 2px | 체크 상자 모서리(라디오는 50%) | 2px |
| 라디오 점 | `--radio-dot-size` | 4px | 선택 시 내부 점(테두리 `(12 - 4) / 2 = 4px`) | 4px |
| 체크·라디오 글자와 상자 | `--checkbox-label-gap` | 9px | 지시기와 라벨 간격 | 9px |
| 단추 높이 | `--control-height-sm` | 24px | 입력 칸과 동일 | 24px |
| 단추 글자 | `--control-font-size` | 12px | 입력 칸과 동일 | 12px |
| 단추 안쪽(왼쪽·오른쪽) | `--button-padding-x` | 12px | 13px - 테두리 1px | 12px |
| 단추 테두리 두께 | `--button-border-width` | 1px | 앱 크롬 1px 테두리 | 1px |
| 단추 모서리 | `--button-radius` | 2px | 앱 크롬 2px 모서리 | 2px |
| 단추 사이 간격 | `--dialog-button-gap` | 12px | 바닥 단추 줄 간격 | 12px |
| 라벨 글자 위 / 아래 | `--label-top-to-text` `--label-bottom-to-text` | 4px / 5px | 칸 위 라벨 수직 패딩 | 4px / 5px |
| 라벨-컨트롤 간격(옆) | `--label-control-gap` | 8px | 라벨 글자 오른쪽 끝에서 컨트롤 왼쪽 끝까지, 공통 `.dialog-row`·`.dialog-grid`·`.find-row` 간격 | 8px |
| 라벨-컨트롤 간격(위) | `--label-control-gap-above` | 10px | 라벨 글자 아래에서 컨트롤 위까지, 칸 위 라벨 배치 | 10px |
| 라벨 옆 간격 | `--dialog-gap` | 8px | 열 간격(라벨-컨트롤 토큰의 바탕 값) | 8px |
| 줄 간격 | `--dialog-row-gap` | 12px | 행 간격 | 12px |
| 묶음 사이 | `--dialog-group-gap` | 8px | 필드셋 간격 | 8px |
| 탭 | `--dialog-tab-height` `--dialog-tab-padding-x` | 높이 24px, 시작 12px, 글자 12px | 촘촘한 도구 대화상자 탭 | 24px / 12px / 12px |
| 제목 줄 | `--dialog-title-height` | 24px | 컨트롤 높이와 동일 | 24px |
| 포커스 고리 | `--focus-ring-width` | 2px | 키보드 포커스 윤곽선 두께 | 2px |

본문 안쪽 여백 `--dialog-padding`(12px)과 제목 줄 높이(24px)도 촘촘한 도구 대화상자 밀도에 맞춰 동일 격자로 정렬합니다.

## 4-4. 작업 영역 치수: SHEET·SLIDE (PD-502)

3단계 작업 영역은 참조 앱 실측 배치·치수를 `tokens.css`의 `--sheet-*`·`--slide-*` 토큰으로 옮기고, 색은 3모드 토큰의 SHEET 초록(`--accent-sheet*`, `--sheet-selection-*`)과 SLIDE 주황(`--accent-slide*`)을 씁니다. 2단계 홈 리본(`ribbon-home.js`)은 그대로 위에 둡니다.

- **SHEET**: 행 높이 16px(`--sheet-row-height`), 행 머리글 28px(`--sheet-row-head-width`), 열 머리글 19px(`--sheet-head-height`), 기본 열 폭 68px(`--sheet-col-width`), 머리글 모서리 칸은 비웁니다. 활성 행·열 머리글과 선택 칸은 SHEET 초록 토큰, `#pane-sheet`의 `--table-selection-*` 오버라이드는 `--sheet-selection-*`입니다. 수식 입력줄은 35px(`--sheet-formula-bar-height`)이며 이름 상자·세로 점 3개 목록(`#btn-name-box-menu`)·취소(`#btn-formula-cancel`)·확인(`#btn-eval-formula`, 22px 아이콘 단추)·`fx`·입력 칸 순서입니다. 탭 바는 30px(`--sheet-tab-bar-height`)으로 왼쪽 `|◀ ◀ ▶ ▶|` 이동 단추 4개(`--sheet-tab-nav-btn-size`)와 `+` 단추를 두고, 활성 탭은 진한 배경과 `--accent-sheet-strong` 글자입니다. 새 탭 바 규칙은 `.sheet-tab-bar:not(.base-sheet-tab-bar)`로 한정해 BASE·HWP·Pages 탭 바를 건드리지 않습니다.
- **SLIDE**: 왼쪽 썸네일 레일 258px(`--slide-rail-width`), 미리보기 204×115px 16:9(`--slide-thumb-width`/`--slide-thumb-height`), 선택 테두리 3px와 번호는 `--accent-slide`, 미리보기 바탕은 `content.css` 종이 팔레트입니다. `slide-thumb-view.js`가 실제 슬라이드 쇼 프레임(`buildSlideFrame`)을 미리보기에 마운트하고 보이는 창과 활성 슬라이드만 최대 16개 유지합니다. 작업 영역은 가운데 정렬 16:9 스테이지(`--slide-workspace-padding-left` 35px·`--slide-workspace-padding-right` 24px)로 구성하고, 노트 상자는 기본 숨김이며 보기 탭의 `슬라이드 노트`로 켜고 끕니다(PD-512).

## 4-5. 4단계 나머지 리본 탭과 눈금자 (PD-503)

4단계는 삽입·레이아웃·참조·검토·수식·데이터·디자인·화면 전환·애니메이션·슬라이드 쇼·보기 탭의 상태형 컨트롤과 DOC·SLIDE 눈금자를 기존 3모드 토큰 위에서 맞춥니다(PD-503). 색은 새로 만들지 않고 SHEET 초록·SLIDE 주황 토큰과 공통 크롬 토큰만 씁니다.

- **리본 상태형 컨트롤**: 선택 콤보 `--ribbon-select-width` 108px, 체크 열 `--ribbon-check-column-width` 156px, 체크 줄 높이 `--ribbon-check-row-height` 20px. `ribbon-tabs.js`가 그룹 끝에 체크 격자·콤보·액션 단추를 붙이고, 값 변경은 기존 메뉴·상태바·설정 저장소와 같은 상태를 씁니다. SHEET 함수 삽입 대화상자(`#sheet-fn-dialog`)는 `.tool-dialog` 키트와 `.dialog-list` 목록·미리 보기 칸만 쓰며, 범주→함수 목록→수식 입력줄 `=NAME(` 삽입 순서입니다.
- **DOC 눈금자(C15)**: 세로 눈금자 폭 24px(`--ruler-v-size`), 모서리 탭 선택 상자 17×16px(`--ruler-tab-width`/`--ruler-tab-height`), 가로 눈금자 20px(`--ruler-size`). `#ruler-corner` 안에 단위 표시 `#ruler-corner-unit`과 `.ruler-tab-selector`를 두고, 보기 탭 `눈금자` 체크박스는 `#app[data-doc-ruler="hidden"]`으로 눈금자와 단위 칸을 숨기며 `localStorage["consorsoffice.doc.rulerShown"]`에 기억합니다. 기본값은 숨김입니다(PD-515에서 참조 앱과 맞춤).
- **SLIDE 눈금자(C16)**: 가로 20px(`--slide-ruler-h-height`), 세로 25px(`--slide-ruler-v-width`), 세로 눈금자와 스테이지 사이 10px(`--slide-ruler-v-gap`). 눈금자는 스테이지 안쪽이 아니라 `#slide-stage-frame` 바깥의 가로 막대와 왼쪽 세로 막대에 그리고, 기본 표시(`ruler: true`)이며 슬라이드 중심을 0으로 양쪽에 같은 간격의 눈금·숫자를 그립니다. 스테이지 비율(`data-aspect`·`data-orientation`)은 프레임과 스테이지에 함께 반영합니다.

## 4-6. 5단계 상태바·백스테이지·상황 메뉴·대화상자 (PD-504)

5단계는 상태 표시줄, 로컬 파일 백스테이지, 리본 단축키 툴팁, 상황 메뉴 섹션, 셀 서식·페이지 설정 대화상자의 배치·치수를 기존 3모드 토큰 위에서 맞춥니다. 색은 새로 만들지 않습니다.

- **상태 표시줄(C13)**: 높이 23px(`--statusbar-height`), 위 경계선, 글자 11px(`--statusbar-font-size`). 보기 아이콘 단추 32×20px(`--statusbar-view-btn-width`·`--statusbar-view-btn-height`), 100% 버튼 44×18px(`--statusbar-zoom-label-width`·`--statusbar-zoom-label-height`), ± 20px(`--zoom-slider-button-size`)를 유지합니다. 로컬 저장 상태는 `#status-save-state`와 `#app[data-save-state="saved|saving|unsaved"]`로 공유합니다.
- **파일 백스테이지(C08)**: `#eo-file-backstage`가 화면 전체를 덮고 왼쪽 215px(`--backstage-side-width`), 본문 위 36px·좌 64px·우 48px 여백, 항목 32px(`--backstage-nav-item-height`)를 씁니다. 로컬 항목과 최근 문서·내 컴퓨터만 두며, 최근 목록은 `.file-backstage-recent-item` 한 줄에 아이콘·이름·종류/경로·시각을 둡니다.
- **상황 메뉴(C10)**: `.context-menu`는 둥근 모서리(`--radius-lg`)와 왼쪽 `.md-icon`·오른쪽 `.md-shortcut`·`.md-sep` 구분선을 쓰고, 기존 `.md-item` 행과 키보드 이동을 유지합니다.
- **대화상자(C11·C12·C23)**: `#sheet-numfmt-dialog` 570×560px(`--numfmt-dialog-width`·`--numfmt-dialog-height`), `#doc-page-setup-dialog` 550×640px(`--page-setup-dialog-width`·`--page-setup-dialog-height`), 화면 여백 32px(`--dialog-viewport-inset`). 두 대화상자는 제목·탭을 가운데 정렬하고 하단 단추를 `취소`(보조, 왼쪽)·`확인`(주, 오른쪽) 순서로 둡니다. 24px 컨트롤·12px 글자·12px 단추 간격·포커스 윤곽과 체크·라디오·스텝퍼 치수(`--checkbox-*`, `--radio-dot-size`, `--stepper-*`)는 그대로 유지합니다.

- **모달 전수 매칭 1배치(PD-581)**: 문서 창의 책갈피(`#doc-bookmark-dialog`, 333px·목록 200×206·옆 단추 82px), 줄 번호(`#doc-linenumbers-dialog`, 339px·입력 열 120px), 단락의 첫 문자 장식(`#doc-dropcap-dialog`, 395px·50×50 그림 선택 3종·32×42 SVG)은 `tokens.css`의 `--modal-bm-*`·`--modal-ln-*`·`--modal-dc-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 색·글꼴·컨트롤 높이는 4-3 콤팩트 규격을 유지한다.
- **모달 전수 매칭 배치 20(PD-607)**: 양식 컨트롤(`#doc-form-dialog`, 420px·종류 탭 3종), 번역(`#doc-translate-dialog`, 참조 루트 뷰 480×272·두 칸 텍스트 영역), 편지 병합(`#doc-mailmerge-dialog`, 480px·구획 4개)은 `tokens.css`의 `--modal-form-*`·`--modal-tr-*`·`--modal-mm-*` 치수 토큰과 기존 `.dialog-tabs`·`.dialog-section-title`·`.dialog-row` 부품만 쓴다. 색·12px 글자·24px 컨트롤은 4-3 콤팩트 규격을 유지한다.

- **모달 전수 매칭 배치 23(PD-611)**: 문서 창의 WordArt 갤러리(`#doc-wa-gallery`, 221px·격자 221×133·52×54 타일·32×32 미리 보기), 페이지 색(`#doc-page-color-dialog`, 360px·`단색`·`그림` 탭·미리 보기 96px), 문서 개요/탐색(`#outline-dialog.doc-outline`, 480px·목록 478×272·행 24px·수준 들여쓰기 13px)은 `tokens.css`의 `--modal-wa-*`·`--modal-pc-*`·`--modal-ol-*` 치수 토큰과 기존 `.dialog-tabs`·`.slide-wa-grid`·`.dialog-footer` 부품만 쓴다. 색·12px 글자·24px 컨트롤은 4-3 콤팩트 규격을 유지한다.

## 4-7. 6단계 마감: 로컬 저장 상태와 입력·포커스 회귀 (PD-507)

6단계는 파일명 옆·상태바의 저장 상태를 로컬 저장 문구로 통일하고, 단축키·드래그·포커스 회귀를 확인합니다. 색·타이포·강조색은 새로 만들지 않고 기존 3모드 토큰을 그대로 씁니다.

- **저장 상태(C30)**: 타이틀바 파일명 옆 `#eo-titlebar-save-state`와 상태바 오른쪽 `#status-save-state`가 같은 문구(`저장됨`·`저장 중`·`저장 안 됨`)를 씁니다. 상태는 `#app[data-save-state="saved|saving|unsaved"]`와 맞춥니다. `#status-save-time`은 저장된 상태에서만 보이고 `YYYY.M.D. 오전/오후 H:MM에 마지막으로 저장되었습니다.` 형식으로 로컬 마지막 저장 시각을 표시합니다. 클라우드 저장 시각·드라이브 문구는 넣지 않습니다. 글자 크기·색은 `--statusbar-font-size`·`--ui-text-muted`를 그대로 쓰고, 타이틀바 저장 상태는 `--ui-text-muted`만 씁니다.
- **포커스(C27)**: 리본 버튼 클릭은 자기 자신으로 포커스를 옮겨 대화상자를 닫을 때 그 버튼으로 돌아갑니다. `sheet-dialog-kit.js`의 `openDialog`/`closeDialog`는 연 자리(`_eoFocusReturn`)를 기억해 닫힘에서 포커스가 대화상자 안에 남거나 사라지면 연 자리로 돌리고, 연 자리가 없으면 고른 리본 탭으로 돌립니다. DOC 페이지 설정은 숨은 네이티브 콤보가 아니라 보이는 `.custom-select-trigger`로 포커스를 보냅니다. 리본 명령 상태를 지켜보는 `ribbon-chrome.js` 관찰자는 상태바 안 속성 변화를 무시해 저장 시각 표시 갱신이 리본 체크박스를 옛 값으로 되돌리지 않게 합니다. 시트 열 너비 조절의 `eo-doc-mutated` 알림은 실제 `Event` 인스턴스로 보냅니다.

- **모달 전수 매칭 5배치(PD-582)**: PDF 분할·병합(`#pdf-splitmerge-dialog`, 480×270 두 패널), 슬라이드 크기(`#slide-size-dialog`, 380×322·시작 번호), 표 삽입(`#slide-table-dialog`, 236×146)은 `tokens.css`의 `--modal-pdf-*`·`--modal-size-*`·`--modal-table-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.
- **모달 전수 매칭 14배치(PD-599)**: 문서 창의 스타일 편집(`#doc-style-edit-dialog`, 420px·`속성`/`서식` 구획·미리 보기), 목차 삽입(`#doc-toc-dialog`, 434px)과 참조 목차 업데이트 창(`#doc-toc-update-dialog`, 434×223), 필드 삽입(`#doc-field-dialog`, 420px·범주/필드 이름 목록·필드 속성·필드 코드)은 `tokens.css`의 `--modal-style-*`·`--modal-toc-*`·`--modal-fld-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 단위 칸은 숫자 칸 바로 뒤의 `.dialog-unit`을 `number-stepper.js`가 상자 안에 넣고 증감 단추를 상자 옆에 둔다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.

- **모달 전수 매칭 21배치 재작업(PD-949)**: 시트 연속 데이터(`#sheet-series-dialog`, 창 423×269·제목 32·내용 423×237, 구분선 403×5 (10,8), 라디오 3열 99×16 (30/140/250, y47/73/99/125), 라벨·입력 84×16·80×24 (8/218,169·100/310,165), 단추 100×24 (203/313,203)), 하이퍼링크 삽입(`#sheet-link-dialog`, 창 415×382·제목 32·내용 415×350, 탭 285.5×24 (65,10.5), 패널 375×266 (20,25), 페이지 369×266/244/266/266(PD-1071), 16×16 SVG 아이콘 2종, 단추 73·50·50×24 (194/281/345,310)), 이동(`#sheet-goto-dialog`, 창 391×368·제목 32·내용 391×336, 목록 371×200 (10,31), 참조 입력 371×24 (10,262), 단추 68.5×24 (10/234/312.5,302))은 `tokens.css`의 `--modal-series-*`·`--modal-slink-*`·`--modal-goto-*` 치수 토큰과 기존 부품 키트 클래스를 쓴다. 테두리는 inset 그림자로 그려 내용 좌표가 0 기준이고, 세 대화상자만 참조 13px 글자를 쓰며 24px 컨트롤·단위·스테퍼 없음은 유지한다. 연속 데이터 단계·종료 값 입력은 숫자 칸 규칙대로 오른쪽 정렬과 `tabular-nums`를 쓰고, 나머지 텍스트 입력은 왼쪽 정렬이다. 콤보·스테퍼·단위 입력은 0개라 공통 마스크를 화면별로 덮지 않는다.

- **모달 전수 매칭 21배치 단위·스테퍼·인셋·너비(PD-964)**: PD-949의 세 시트 대화상자(연속 데이터·하이퍼링크 삽입·이동)는 크기 토큰별 글자 시작 인셋 `--control-inset-sm` 10px(`calc(var(--control-inset-sm) - var(--control-border-width))` = 9px 안쪽 + 1px 테두리)을 쓰고 화면별 패딩 토큰을 두지 않는다. 너비는 내용 종류별 화면 토큰 `--sheet-box-width-short` 80px(연속 데이터 숫자 칸), `--sheet-box-width-medium` 160px(콤보 예약), `--sheet-box-width-full`(하이퍼링크 337px·이동 371px의 긴 텍스트 칸과 목록)으로 정하며 공통 box-width 토큰(예약 번호 960)이 합류할 때 치환한다. 하이퍼링크 삽입은 세 탭 모두 라벨·입력·목록 왼쪽 x16·오른쪽 x353 정렬선을, 이동은 라벨·목록·참조 입력 왼쪽 x10·오른쪽 x381 정렬선을 쓴다. 세 대화상자에는 보이는 콤보·단위·스테퍼가 0개이고(하이퍼링크 숨긴 호환 `select#sheet-link-sheet` 1개만 유지) 공통 마스크·스테퍼 규칙을 화면별로 덮지 않는다. 참조 캡처 1장(`.scratch/reference-unit-stepper.png`)의 새 양식은 적용할 컨트롤이 0개이며 픽셀 1:1 동일성을 주장하지 않는다.

- **모달 전수 매칭 21배치 전수 재검토 재작업(PD-997)**: 세 시트 대화상자(연속 데이터 `#sheet-series-dialog` 423×261·하이퍼링크 삽입 `#sheet-link-dialog` 415×374·이동 `#sheet-goto-dialog` 391×360)에서 13px/32px 예외(`--modal-*-title-height`, `REFERENCE_DIALOG_SIZES`)와 임시 `--sheet-box-width-*` 토큰을 제거하고 공통 `--dialog-title-height` 24px·`--control-font-size` 12px·`--control-inset-sm` 10px·`--control-width-sm` 88px·`--control-width-md` 136px·`--control-width-lg` 200px·`--control-width-full` 100%·`--dialog-label-col-width` 125px·`--label-control-gap` 8px·`--label-control-gap-above` 10px로 통일한다. 하이퍼링크 삽입은 폴더 SVG 하드코딩 색을 제거해 단색 `currentColor`로 통일하고(파일 위치 찾기는 `file:` 스킴 거부 보안 정책으로 비활성 유지·결정 대기), 세 탭 라벨을 접근키·콜론 혼재 없는 공식 문구와 10px 위 간격으로 통일한다. 연속 데이터는 단계·종료 값 입력을 왼쪽 정렬·88px(`--control-width-sm`)·세로 중심 일치로 바꾸고 구현된 `추세(T)` 체크박스를 노출한다. 이동은 창 제목과 중복된 `이동:` 라벨을 제거하고 목록을 `aria-labelledby="sheet-goto-title"`로 연결한다.

- **모달 전수 매칭 24배치(PD-612)**: 시트 표 만들기(`#sheet-table-dialog`, 298×151·238px 입력·100px 단추), 이동 옵션(`#sheet-special-dialog`, 522×323·두 열 옵션·66px 단추), 사용자 지정 자동 필터(`#sheet-filter-dialog`, 420px·내용 폭 조건 콤보)는 `tokens.css`의 `--modal-tbl-*`·`--modal-sp-*`·`--modal-flt-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.

- **모달 전수 매칭 15배치(PD-601)**: 문서의 단(`#doc-columns-dialog`, 478×412 내용), 문서 보호(`#office-password-dialog`, 380×208 내용), 열기 암호(`#office-open-password-dialog`, 380×120 내용)는 `tokens.css`의 `--modal-col-*`·`--modal-pwd-*`·`--modal-openpwd-*` 치수 토큰과 기존 부품 키트 클래스(아이콘 라디오 카드·스텝퍼·칸·단추)만 쓴다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.


## 4-8. 컨트롤 해부학 공통 규칙

목록 펼침과 값 증감은 화면마다 따로 그리지 않고 이 공통 규칙 하나를 씁니다. 수치는 `tokens.css`와 `scripts/test-control-anatomy-core.mjs`가 검증합니다.

- 드롭다운·리본·메뉴 글리프는 24 viewBox 선형 chevron 하나만 씁니다. 펼침은 path `M5.5 9L12 15.5L18.5 9`, 오른쪽은 `M9 5.5L15.5 12L9 18.5`이며 stroke 1.75, round cap/join입니다. 콤보 상자(`.custom-select-arrow::before`)도 공통 `--chevron-down-mask`의 단일 선형 chevron-down을 `--chevron-glyph-sm`(12px)로 그리며 위·아래 쌍 쉐브론(`--combo-caret-mask`·`--combo-caret-size`)은 쓰지 않습니다(PD-779, QA 결정 2026-12-25). HWP 오버레이 번들의 콤보 CSS도 같은 12px 단일 선형 쉐브론을 씁니다.
- 스테퍼는 참조 실측과 같은 별도 20×24 둥근 회색 상자입니다. 입력 상자 오른쪽 8px(`--stepper-gap`) 뒤에 `--stepper-width` 20px 상자를 두고, 상자 바탕은 라이트 #ebebeb·다크 #434343(`--stepper-fill-bg`), 테두리는 없고 모서리 반경 6px(`--stepper-radius`), 두 12px 단추 칸 가운데 y12에 1px 가로 구분선(`--stepper-divider-width`, `--stepper-divider-color` 라이트 #cbcbcb·다크 #636363)을 둡니다. 위·아래 단추 글리프(`.eo-stepper-button .eo-chevron`, `.sb-step-btn .eo-chevron`, HWP `.hwp-step::before`)는 `--stepper-up-mask` `M1.08 6.17L6 0.83L10.92 6.17`·`--stepper-down-mask` `M1.08 0.83L6 6.17L10.92 0.83`, viewBox `0 0 12 7`, `fill='none'`, `stroke='black'`, `stroke-width='1.66'`, round cap/join인 12×7px 쉐브론입니다(`--stepper-glyph-width`·`--stepper-glyph-height`, `--stepper-glyph-offset-x`·`--stepper-glyph-offset-y`로 서브픽셀 정렬). 두 마스크 토큰은 `toolbar.css`와 HWP `eo-overrides.css`에 각 1번씩 정의하고, 글리프 색은 `--stepper-glyph-color`(라이트 #767676·다크 #aaaaaa)이며 화면별 덮개로 다시 그리지 않습니다. 입력 상자 높이 24px와 스테퍼 상자 높이 24px는 같은 줄에서 위·아래가 맞고, 콤보 캐럿(`--chevron-down-mask` 단일 선형 chevron-down)과 스테퍼 쉐브론은 서로 다른 마스크 토큰입니다(PD-779, QA 결정 2026-12-25). 이 두 토큰 밖의 채운 삼각형 마스크·테두리 삼각형·세 점 폴리곤은 쓰지 않습니다.
- 라벨과 컨트롤 사이는 공통 간격 토큰 하나만 씁니다(PD-912). 옆 배치에서는 라벨 글자 오른쪽 끝에서 컨트롤 상자 왼쪽 끝까지 `--label-control-gap` 8px, 위 배치에서는 라벨 글자 아래에서 컨트롤 위까지 `--label-control-gap-above` 10px이며, 라벨 글자 끝은 상자 폭이 아니라 실제 글자 경계로 잽니다. 공통 `.dialog-row`·`.dialog-grid`·`.find-row`와 라벨 열이 이 토큰을 쓰고, 화면별로 `left`·`margin`·`gap`을 덧대어 간격을 넓히지 않습니다. HWP 오버레이의 `apps/hwp-studio/src/eo-overrides.css`도 같은 두 토큰을 정의하고 `.hwp-tc-label`·`.hwp-zoom-label`·`.hwp-nn-label`·`.hwp-rc-count-label`이 같은 간격을 씁니다. `scripts/webkit-dom/label-gap.mjs`의 `collectLabelGaps`가 열린 대화상자의 모든 라벨-컨트롤 쌍을 옆·위로 나눠 재고 `scripts/webkit-dom/dialog-layout.mjs`의 레이아웃 가드가 토큰을 넘는 쌍을 실패로 처리하며, `scripts/audit-label-gap.mjs`가 전 모달을 감사합니다.
- 크기 토큰은 쉐브론 글리프 sm 12px(`--chevron-glyph-sm`), md 16px(`--chevron-glyph-md`), 쉐브론 칸 16px(`--chevron-slot`), 스텝퍼 상자 20px(`--stepper-width`)·간격 8px(`--stepper-gap`)·모서리 6px(`--stepper-radius`)·글리프 12×7px(`--stepper-glyph-width`·`--stepper-glyph-height`)·구분선 1px(`--stepper-divider-width`), 컨트롤 높이 sm 24px(`--control-height-sm`)·md 28px(`--control-height-md`)·lg 32px(`--control-height-lg`)입니다.
- 콤보 상자는 CSS Grid `minmax(0, 1fr) var(--chevron-slot)`, 세로 가운데 맞춤, 왼쪽 안쪽 `--control-padding-x` 9px, 오른쪽 안쪽 `--picker-padding-end` 5.5px, 글자와 쉐브론 사이 `--picker-text-gap` 5px이며 값은 왼쪽 정렬과 말줄임을 씁니다.
- 숫자 칸 값은 오른쪽 정렬과 `tabular-nums`를 씁니다.
- 스테퍼는 입력 상자와 분리된 20×24 상자(`--stepper-width`, `--stepper-radius`, `--stepper-fill-bg`)에 12px 단추 두 개를 쌓고 가운데 1px 구분선(`--stepper-divider-width`, `--stepper-divider-color`)을 둡니다. 글리프는 위·아래 `--stepper-up-mask`·`--stepper-down-mask`의 12×7px 쉐브론(`--stepper-glyph-width`·`--stepper-glyph-height`)을 각 단추 중심(10,6)·(10,18)에 둡니다. 선형 쉐브론 마스크(`--chevron-*`)나 찌그러진 mask-size·회전을 쓰지 않습니다.
- 단위(mm/pt/cm/%/° 등)는 숫자 입력 박스 안, 스테퍼 단추는 박스 옆입니다. `number-stepper.js`가 숫자 칸 바로 뒤의 `.dialog-unit`(페이지 인스펙터의 `.pages-insp-unit.dialog-unit` 포함)을 항상 `.eo-stepper` 안으로 넣으므로 화면별 `data-unit-inside` 플래그나 바깥 단위 배치는 쓰지 않습니다. 공유 크기 묶음(`.sb-size-group`)과 한글 확대/축소 상자(`.hwp-zoom-box`)의 단위는 그 묶음 테두리 안에 있습니다.
- 콤보·셀렉트·스테퍼·단위 입력 박스의 높이는 `--control-height-sm` 24px·`--control-height-md` 28px·`--control-height-lg` 32px 중 하나만 씁니다. 높이를 `auto`나 다른 px 값으로 덮어쓰지 않습니다.
- 2줄 라벨 큰 단추(`.eo-ribbon-btn-multiline`·`.eo-home-btn-multiline`)는 74px 단추 높이와 80px 리본 높이를 유지하도록 아이콘 `--ribbon-btn-multiline-icon-size`(24px)와 라벨 줄높이 `--ribbon-btn-multiline-label-line-height`(12px)를 씁니다. 버튼 내용 높이 66px = 아이콘 24 + 라벨 위 간격 2 + 두 줄 24 + 캐럿 간격 2 + 캐럿 12에 2px 여유가 남아 캐럿이 버튼 안쪽에 들어오고 넘침은 0입니다. 홈 라벨은 `white-space: pre-line`으로 줄바꿈을 표시합니다.
- 콤보 컨트롤의 오른쪽 끝 안쪽 여백은 `--picker-padding-end` 5.5px, 메뉴 하위 항목의 오른쪽 여백은 8px(`--space-4`)이며 하위 화살표는 세로 가운데의 고정 슬롯에 둡니다.
- 리본 분할 단추(`.eo-ribbon-btn`·`.eo-home-btn`)의 캐럿은 아이콘·글자 바로 아래 가운데에 둡니다. 글자·아이콘 하단에서 캐럿 상단까지의 간격은 `--ribbon-caret-gap`(2px) 하나이며, 두 단추는 안쪽 flex `gap: 0`과 라벨 위 `--ribbon-btn-gap`을 쓰고 캐럿은 `margin-top: var(--ribbon-caret-gap)`을 씁니다. 리본 캐럿의 절대 `right`/`bottom` 고정은 0개입니다.
- 메뉴 하위 항목(`.md-sub`)은 오른쪽 끝 고정 슬롯 `--chevron-slot` 16px에 공통 선형 `chevron-right`(`--chevron-glyph-md` 16px)를 세로 가운데로 두고 `margin-left: auto`로 오른쪽 끝에 붙입니다. 모든 `.md-sub`는 직접 자식 `.md-arrow`를 가지며, HWP 오버레이 `.md-arrow::before`도 같은 슬롯과 공통 마스크를 씁니다.

## 5. 새 화면을 만들 때

1. 색은 위 토큰만, 간격·반경은 `--space-*`·`--radius-*`.
2. 새 클래스를 만들기 전에 rhwp-studio의 `tb-btn`, `sb-*`, `dialog-btn`, `md-item` 같은 기존 클래스를 씁니다.
3. 인라인 `style="…"` 속성과 `<style>` 주입을 쓰지 않습니다(CSP).
4. 라이트와 다크 둘 다에서 확인하고, 문서 내용 색이 필요하면 `content.css`에 둡니다.
5. 기본 버튼은 `--accent-strong` 바탕입니다(참조 앱은 `--accent-primary`, 흰 글자 대비 3.7:1이라 4.5:1에 못 미쳐 의도적으로 다릅니다, PD-098 5항·PD-166).
6. UI·UX 구성은 rhwp-studio(참조 앱) 기준을 우선 따르고, rhwp-studio에 대응 요소가 없는 시트·슬라이드·PDF 고유 구성 요소(슬라이서 등)는 표준 데스크톱 오피스 프로그램의 배치·동작 해부 구조를 따르되 색·테두리·아이콘은 위 토큰과 `ui/icons.js`로만 그립니다(QA 승인 2026-11-19).
7. 대화상자는 4-2의 키트 클래스만 씁니다. 키트에 없는 컨트롤 클래스가 필요하면 표에 PD 번호와 함께 한 줄을 먼저 올립니다.
8. 높이·글자 크기·안쪽 여백·간격은 크기 토큰(`--control-height-*`, `--font-size-*`, `--space-*`, `--dialog-*`)으로만 적고 리터럴 px를 새로 쓰지 않습니다. 필요한 토큰이 없으면 참조 앱 값으로 `tokens.css`에 더합니다.
9. 같은 대화상자가 참조 앱에 있으면 두 앱을 나란히 캡처해 라벨 시작 위치, 컨트롤 높이, 글자 크기, 단추 줄이 같은지 봅니다. 없으면 같은 키트의 가장 가까운 대화상자와 맞춥니다.
10. `scripts/webkit-dom/dialogs.mjs`에 대화상자를 여는 단계를 더해 줄 맞춤·크기 토큰·잘림 검사를 통과시킵니다.

## 6. 가드 방식 (PD-778)

디자인 가드는 아래 다섯 방식만 둡니다. 파일 줄 수 상한이나 줄 수 안내 경고처럼 디자인 결함과 무관한 수치 제한은 두지 않습니다.

1. **컴포넌트 단위 시험**: `scripts/test-webui-custom-select.mjs`, `scripts/test-webui-number-stepper.mjs`, `scripts/test-webui-color-picker.mjs`가 콤보·스테퍼·색 선택의 렌더와 열림/닫힘, 비활성, 키보드(Enter·Space·화살표·Home·End·Escape), 값 동기화를 확인합니다.
2. **스크린샷 회귀**: `scripts/test-support/control-gallery.mjs`의 컨트롤 갤러리(콤보 닫힘·비활성·열림, 스테퍼와 단위, 색상, 리본 캐럿, 메뉴)를 `scripts/webkit-dom/control-gallery.mjs`가 실제 WebKit에서 캡처해 `fixtures/design-controls/control-gallery-light.png`·`control-gallery-dark.png`(900×540) 기준 이미지와 비교합니다. 실행은 `EO_ONLY=gallery node scripts/webkit-dom/run.mjs <captureDir>`입니다(엔진·`EO_PW_DIR` 준비는 `docs/DEVELOPMENT.md`와 같습니다). 비교는 크기와 채널을 맞추고 채널 차이 3 이하 노이즈를 허용하면서 다른 픽셀 비율이 0.05%를 넘으면 실패합니다.
   - **기준 이미지 갱신 절차**: 컨트롤 모양이 의도대로 바뀐 변경에서만, CI와 같은 WebKit 빌드·플랫폼에서 `EO_ONLY=gallery EO_UPDATE_CONTROL_GALLERY=1 node scripts/webkit-dom/run.mjs <captureDir>`로 두 테마 기준 이미지를 다시 만듭니다. 갤러리 캡처 두 장을 100%와 확대 크롭으로 확인해 글자 잘림·겹침·캐럿 위치·테마 색이 맞는지 본 뒤에만 함께 커밋합니다. 그다음 `EO_UPDATE_CONTROL_GALLERY` 없이 다시 실행해 통과를 확인합니다. 차이를 숨기려고 기준 이미지만 바꾸지 않습니다.
3. **스타일 린트**: `scripts/design-guard.mjs`가 토큰 밖 리터럴 높이·안쪽 여백·글자/줄/간격(`sizeViolations`, 스크립트 CSS 포함), 박스 `text-align: center`(예외는 `CENTER_BOX_EXCEPTIONS`의 기호 코드 라벨과 슬라이드 레이아웃 선택 항목 둘만), 채워진 삼각형 마스크·테두리 삼각형·세 점 폴리곤(`triangleMaskViolations`), 스테퍼 박스·구분선·글리프 치수 이탈(`stepperGeometryViolations`), 스테퍼 공용 쉐브론 마스크 이탈·회전(`stepperGlyphViolations`)과 글자 화살표·삼각형 글리프(`glyphArrows`), 음수 캐럿 오프셋·축소(`caretOffsetViolations`), 입력 박스 밖 단위(`unitOutsideBoxViolations`), 콤보·셀렉트·스텝퍼·단위 칸의 높이 토큰 이탈(`controlHeightViolations`, 갤러리 목업 인라인 높이는 `inlineControlHeightViolations`), 리본 캐럿 간격 토큰 이탈(`ribbonCaretGapViolations`), 2줄 라벨 큰 단추 넘침(`ribbonMultilineFitViolations`), 하위 메뉴 화살표 누락·슬롯 이탈(`menuSubArrowViolations`·`menuSubArrowBuilderViolations`·`menuArrowSlotViolations`)을 검사합니다. 토큰 값 해석은 `scripts/design-tokens.mjs` 한 곳에서 합니다. 기존 트리가 이미 어기는 줄은 `scripts/design-guard-known.mjs`에만 적고 고치는 변경에서 함께 지웁니다.
4. **접근성**: `scripts/test-webui-a11y-check-pd463.mjs`가 접근성 검사 규칙·창·빠른 수정을 유지하고, `scripts/test-webui-a11y.mjs`와 `scripts/webkit-dom/control-gallery.mjs`가 컨트롤 갤러리의 모든 콤보·색 단추·스테퍼·메뉴에 `aria-haspopup`·`aria-expanded`·`aria-label`(색 단추는 `aria-controls`)이 붙는지 확인합니다(PD-887).
5. **디자인 문서 린트**: `scripts/test-design-guard.mjs`가 `designDocViolations`로 이 문서 4-2 부품 키트의 콤팩트 규격 수치, 4-3 컨트롤 크기표의 기준값·측정 px·색·`rgb()` 값, 토큰 옆 괄호 px 표기가 `tokens.css`의 실제 토큰 값과 같은지 검사합니다.
- **모달 전수 매칭 배치 21 실화면·공식 문서 대조 재작업(PD-1032)**: 공개 한국어 데스크톱 스프레드시트 실화면과 한국어 공식 지원 문서로 세 시트 대화상자의 문구를 재대조한다. `#sheet-link-dialog`는 탭을 `기존 파일/웹 페이지(X)`·`현재 문서(A)`·`전자 메일 주소(M)`로 하고 탭 폭 375px(왼쪽 20px)에서 넘침을 막으며, 실화면 접근키·콜론 라벨 `표시할 텍스트(T):`·`주소(E):`·`참조할 셀 입력(E):`·`이 문서에서 위치 선택(C):`·`전자 메일 주소:`를 복원한다. `#sheet-series-dialog`는 머리글을 콜론 없는 `방향`·`유형`·`날짜 단위`로 바꾸고 `추세(T)`와 단계 값·종료 값 접근키를 유지한다. `#sheet-goto-dialog`는 실화면의 `이동:` 목록 라벨(위 10px, 목록 위 31px·높이 200px)·`참조(R):`·`옵션(S)…`를 복원하고 제목과 `이동:` 라벨 중복을 명시적 예외로 둔다. `#btn-sheet-link-file-search`는 `file:` 스킴 거부 정책으로 비활성 유지·결정 대기다. 공개 실화면은 좌측 `연결 대상:` 세로 메뉴·`새 문서 만들기(N)`·전자 메일 제목 필드를 포함하나 이번 범위에서는 구현하지 않고 보고서에 기능 부재·미확인으로 남긴다(현행 데스크톱 스프레드시트 앱 고해상도 캡처 미확보, 픽셀 1:1 미주장).
- **하이퍼링크 좌측 연결 대상 세로 메뉴·전자 메일 제목(PD-1040)**: `#sheet-link-dialog`의 수평 탭 띠를 지우고 좌측 `연결 대상:` 라벨과 세로 `tablist`(대상 행 높이 60px·줄 높이 14px, 왼쪽 20px·위 25px)로 바꾼다. 내용 패널은 왼쪽 118px·폭 277px이며 구 `--modal-slink-tabs-*`·`--modal-slink-icon-left` 토큰은 삭제한다. 전자 메일 탭은 `전자 메일 주소(E):`와 `제목(U):` 입력(`#sheet-link-email-subject`, maxlength 255)을 두고 저장 대상의 `?subject=`만 안전하게 인코딩한다. `새 문서 만들기(N)`은 `file:` 스킴 거부와 새 문서 경로 선택 IPC 부재로 기능 부재·결정 대기이며 픽셀 1:1 판정은 일부다.
- **하이퍼링크 화면 설명·최근 주소 목록·새 문서 만들기(PD-1071)**: 네 탭의 표시할 텍스트 입력 오른쪽에 같은 행 높이의 `화면 설명(P)…` 단추(`#btn-sheet-link-tip-web`·`-doc`·`-new`·`-email`, `--modal-slink-tip-width`·`--modal-slink-tip-gap`)를 두고, 화면 설명 하위 대화상자(`#sheet-link-tip-dialog`, `--modal-slink-tip-dialog-width`)는 `화면 설명` 제목·`화면 설명 텍스트(T):` 라벨·255자 입력·`취소`→`확인`을 쓴다. 웹 탭에는 `열어 본 페이지(B):`(`#sheet-link-web-pages`, `--modal-slink-pages-top` 122px)와 `최근에 사용한 파일(F):`(`#sheet-link-web-files`, `--modal-slink-files-top` 191px) 목록을 행 높이 `--modal-slink-row-height`·목록 높이 `--modal-slink-web-recent-height` 34px로, 전자 메일 탭 아래에는 `최근에 사용한 전자 메일 주소(C):` 목록(`#sheet-link-email-recent`, `--modal-slink-recent-height` 58px)을 `--modal-slink-row4-top`에 두며, 각각 `consorsoffice.sheet.recentLinkEmails`·`recentLinkPages`·`recentLinkFiles`에 정규화된 `mailto:`·`http(s)`·`file:///` 대상을 최신 우선 최대 8개로 보관한다. 목록은 방향키·Home/End·Enter/Space로 고르고 Delete/Backspace로 최근 항목을 지우며, 접근키 글자는 `.dialog-key` 밑줄과 명시적 `data-accesskey`로 바인딩한다. 세로 메뉴의 `새 문서 만들기(N)` 탭(`#sheet-link-tab-new`)과 패널(`#sheet-link-pane-new`, 높이 `--modal-slink-new-height` 266px)은 `표시할 텍스트(T):`·`화면 설명(P)…`·`새 문서 이름(D):`(`#sheet-link-new-name`, maxlength 200)·`전체 경로:` 읽기 전용 입력(`#sheet-link-new-path`)과 같은 행 `변경…`(`#btn-sheet-link-new-change`, 폭 `--modal-slink-new-change-width` 73px)·`문서 편집:` 라디오(`문서를 나중에 편집` 기본·`문서를 지금 편집`, 행 높이 `--modal-slink-option-height` 18px)를 183px·208px·228px 행에 두고, 값은 셸이 사용자 고른 폴더에 빈 XLSX를 만들고 돌려준 `file:///` 주소만 보여 주며 페이지는 경로를 저장하거나 보내지 않는다. 대화상자 크기 415×374는 그대로다.
- **하이퍼링크 잔여 정리(PD-1080)**: `#sheet-link-dialog`의 웹 탭은 `찾는 위치(L):` 라벨과 공통 단일 chevron 콤보(`#sheet-link-lookin`, `select.sb-combo.dialog-select`, 폭 `--modal-slink-lookin-width` 205px, 위 `--modal-slink-web-row2-top` 57px + 라벨 높이 + 10px; 값은 다른 폴더와 겹치지 않는 가장 짧은 경로 꼬리인 폴더 이름으로 말줄임 없이 표시)를 두고, 그 아래 왼쪽 분류 트리 `#sheet-link-web-places`(폭 `--modal-slink-places-width` 183px·높이 `--modal-slink-places-height` 95px, 분류 열 `--modal-slink-places-cats-width` 78px, `현재 폴더(U)`·`열어 본 웹 페이지(B)`·`최근에 사용한 파일(C)` 세 버튼을 같은 높이로 나누고 안쪽 `<span>`에 라벨·`dialog-key`를 담아 줄바꿈이 접근키를 가르지 않으며 목록 `#sheet-link-web-entries`, 행 높이 `--modal-slink-row-height`)를 `--modal-slink-places-top` 114px에 둔다. 아이콘 줄(`#btn-sheet-link-up`·`#btn-sheet-link-preview`·`#btn-sheet-link-file-search`, 16×16 단일 `currentColor`)은 `--modal-slink-lookin-icons-top` 86px에 있고 파일 위치 찾기는 활성화되며, `책갈피(O)…` 단추(`#btn-sheet-link-bookmark`, 폭 `--modal-slink-bookmark-width` 88px)는 트리와 같은 위에 오른쪽 정렬한다. `주소(E):` 라벨과 입력은 `--modal-slink-address-label-top` 217px·`--modal-slink-address-input-top` 242px로 내린다. `#sheet-link-bookmark-dialog`는 폭 `--modal-slink-bookmark-dialog-width` 280px·제목 `책갈피`·라벨 `정의된 이름:`·목록 높이 `--modal-slink-bookmark-list-height` 96px·빈 안내 `정의된 이름이 없습니다.`·`취소`→`확인`을 쓴다. 현재 문서 목록 `#sheet-link-list`는 `셀 참조`와 `정의된 이름` 머리글 행(`li.sheet-link-group`, `role="presentation"`)으로 항목을 묶는다. 구 `--modal-slink-pages-top`·`--modal-slink-files-top`·`--modal-slink-web-recent-height`와 웹 탭의 별도 목록 `#sheet-link-web-pages`·`#sheet-link-web-files`는 삭제했고, 대화상자 크기 415×374·12px 글자·24px 제목·푸터 `취소`→`확인`·단일 chevron·라벨 8px/10px 간격 규칙은 그대로다.
- **하이퍼링크 주소 목록 가로 스크롤(PD-1083)**: `#sheet-link-web-entries`(약 103px 폭)와 `#sheet-link-email-recent`(약 275px 폭)의 긴 `https://`·`file:///`·`mailto:` 주소가 말줄임으로 잘리지 않도록 두 목록을 `overflow: auto`로 두고 행 `li`에 `box-sizing: border-box; width: max-content; min-width: 100%; white-space: nowrap; overflow: visible; text-overflow: clip;`를 적용한다. 참조 실화면의 고정 폭·단일 행(`--modal-slink-row-height` 17px)·스크롤 목록 구조와 참조 스크롤 뷰의 가로 스크롤러(`link-tabs.txt`)에 맞춘 가로 스크롤이며, 목록 폭 `--modal-slink-places-width` 183px·분류 열 `--modal-slink-places-cats-width` 78px·목록 높이 `--modal-slink-places-height` 95px·전자 메일 목록 높이 `--modal-slink-recent-height` 58px·대화상자 415×374는 그대로다. 짧은 행은 목록을 채우고 선택 강조 행은 전체 주소 폭까지 이어지며, 다른 `.tool-dialog .dialog-list li` 말줄임 규칙은 유지한다. 새 토큰·아이콘·요소는 없다.
