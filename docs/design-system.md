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
- 드롭다운 화살표(콤보, 색 선택 단추, 이름 상자, 필터 단추)는 글자가 아니라 자체 24x24 선형 `chevron-down` SVG 마스크입니다(`.eo-chevron`, `toolbar.css`, PD-377, PD-475). 콤보 캐럿도 같은 단일 `chevron-down`을 쓰며 위·아래 쌍 쉐브론을 두지 않습니다(PD-779). 단위·스테퍼 칸은 한 테두리 상자 안 왼쪽에 값과 단위를 붙여 두고(예 `0자`, `0줄`) 오른쪽 끝 `--stepper-width` 16px 칸에 작은 위·아래 쉐브론(`--stepper-glyph-width` 6px × `--stepper-glyph-height` 3.5px, `--stepper-up-mask`/`--stepper-down-mask`)을 쌓습니다. 별도 스테퍼 상자·구분선·입력 상자와의 간격은 없습니다(PD-946, 참조 캡처 실측). 모든 상자 컨트롤의 글자 시작 인셋은 컨트롤 종류가 아니라 크기 토큰(`--control-inset-sm`·`--control-inset-md`·`--control-inset-lg`)이 정합니다(PD-952). 글자 화살표(`▸ ▾ → ‹ ›` 등)는 `▾`도 예외 없이 `scripts/test-design-guard.mjs`가 막고(`SANCTIONED_CARETS`는 비어 있습니다), CSS `content`의 `"\25BE"` 같은 이스케이프도 같이 봅니다. 체크·라디오 메뉴 항목은 글리프 없이 참조 앱처럼 `aria-checked="true"`에 `.md-item.active`와 같은 바탕·글자색(`--ui-selected`, `--color-primary-dark`)을 씁니다.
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
| `.dialog-label` | 라벨 | 글자 `--font-size-sm`, 최소 폭 `--dialog-label-min-width`, 찾기류 열은 `--dialog-label-width`, 공통 첫 라벨 열은 `--dialog-label-column`, 오른쪽 맞춤, 칸 위 라벨은 글자 위 `--label-top-to-text`·아래 `--label-bottom-to-text` | dialogs.css 121-126, find-dialog.css 36-38 | 글자 12px, 위 4px, 아래 5px, 라벨 열 125px | PD-098, PD-378, PD-960 |
| `.dialog-input` `.dialog-text-input` | 숫자·글 입력 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 너비 `--control-width-sm`(숫자)·`--control-width-full`(긴 텍스트), 왼쪽 안쪽 `--control-inset-sm`(바깥 테두리 기준 글자 시작), 오른쪽 안쪽 `--control-padding-x`, 테두리 `--control-border-width`, 모서리 `--control-radius` | dialogs.css 128-146·634-646, find-dialog.css 42-47 | 높이 24px, 글자 12px, 너비 88px / 100%, 글자 시작 10px, 테두리 1px, 모서리 2px | PD-098, PD-378, PD-952, PD-960 |
| `.dialog-select` `.sb-combo` `.native-select-hidden` `.custom-select` `.custom-select-trigger` `.custom-select-value` `.custom-select-arrow` `.custom-select-sizer` `.custom-select-menu` `.custom-select-option` `.custom-select-group` | 콤보(`ui/custom-select.js`가 `<select class="dialog-select">`를 `.custom-select`로 바꾸고 원래 요소는 `.native-select-hidden`) | 높이 `--control-height-sm`, 너비 `--control-width-md`(긴 선택지 와이드 창·도구줄·리본 `--control-width-lg`, 좁은 창 `--control-width-full`), 글자 `--control-font-size`, 글자 시작 `--control-inset-sm`, 쉐브론 칸 `--chevron-slot`과 끝 안쪽 `--picker-padding-end`, 글자와 쉐브론 `--picker-text-gap`, 콤보 캐럿은 toolbar.css 공통 단일 선형 chevron-down(`--chevron-glyph-sm` 12px), 화살표 칸의 구분선은 없고 쉐브론만 | dialogs.css 154-169 | 높이 24px, 글자 12px, 너비 136px / 200px / 100%, 글자 시작 10px, 쉐브론 칸 16px, 끝 5.5px, 글자와 쉐브론 5px | PD-098, PD-377, PD-378, PD-779, PD-952, PD-960, PD-994 |
| `.dialog-checkbox` `.dialog-radio-group` `.dialog-icon-radio-group` `.icon-radio-card` `.icon-radio-icon` `.icon-radio-input` `.icon-radio-text` | 체크·라디오(`input[type="checkbox"]`·`[type="radio"]`는 전부 `shell.css`의 한 규칙)와 아이콘 라디오 카드 | 글자 `--control-font-size`, 상자 `--checkbox-size`, 테두리 `--checkbox-border-width`, 모서리 `--checkbox-radius`, 글자와 상자 `--checkbox-label-gap`, 카드 간격 `--space-3`·안쪽 `--space-3` `--space-4`·글자 `--font-size-xs` | dialogs.css 176-193·572-584 | 상자 12px, 테두리 2px, 모서리 2px, 글자와 상자 9px | PD-098, PD-378, PD-383 |
| `.dialog-unit` | 단위 표기(스테퍼 상자 안에서는 값과 같은 글자·색) | 글자 `--font-size-xs`, 스테퍼 안에서는 `--control-font-size`와 `--color-text` 상속 | dialogs.css 171-174 | 글자 11px, 스테퍼 안 12px | PD-098, PD-378, PD-946 |
| `.dialog-swatch` `.dialog-swatch-chip` `.dialog-color-host` `.sb-color-host` `.eo-color-input` `.eo-color-palette` `.sb-hl-palette` `.sb-hl-palette-row` `.sb-hl-palette-actions` `.sb-hl-swatch` | 색 선택(`ui/color-picker.js`) | 높이 `--control-height-sm`, 콤보와 같은 안쪽 | toolbar.css 팔레트 | 콤보와 같음 | PD-098, PD-378 |
| `.dialog-btn-group` | 붙은 단추 묶음 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 끝 모서리 `--control-radius` | dialogs.css 586-624 | 높이 24px, 글자 12px | PD-098, PD-378 |
| `.dialog-footer` `.dialog-btn` `.dialog-btn-primary` | 아래 단추 줄 | 높이 `--control-height-sm`, 글자 `--control-font-size`, 안쪽 `--button-padding-x`, 테두리 `--button-border-width`, 모서리 `--button-radius`, 단추 간격 `--dialog-button-gap` | dialogs.css 195-238 | 높이 24px, 글자 12px, 안쪽 12px, 테두리 1px, 모서리 2px, 간격 12px | PD-098, PD-378 |
| `.dialog-tabs` `.dialog-tab` `.dialog-tab-panel` | 탭 | 높이 `--dialog-tab-height`, 좌우 안쪽 `--dialog-tab-padding-x`, 글자 `--control-font-size` | dialogs.css 530-570 | 촘촘한 탭: 높이 24px, 시작 12px, 글자 12px | PD-098, PD-378 |
| `.dialog-list` | 목록 상자 | 글자 `--font-size-sm`, 행 안쪽 `--list-row-padding-y` `--list-row-padding-x` | style-dialog.css 30-50 | 글자 12px | PD-098, PD-378 |
| `.dialog-grid` `.dialog-grid-wide` `.dialog-field` `.dialog-swatch-text` | 라벨·칸·라벨·칸·단위 열 격자와 칸이 셀을 채우는 폭, 색 단추의 이름 | 간격 `--dialog-row-gap` `--dialog-gap`, 글자 `--font-size-sm`, 미리 보기 `--dialog-preview-height` | char-shape-dialog.css 4-31 | 줄 간격 12px, 열 간격 8px | PD-376, PD-378 |
| `.eo-stepper` `.eo-stepper-input` `.eo-stepper-buttons` `.eo-stepper-button` `.eo-chevron` `.eo-chevron-up` | 숫자 칸(`ui/number-stepper.js` 자체 구현이 모든 `input[type="number"]`를 `.eo-stepper`로 감싸고, 칸의 클래스는 상자가 이어받는다)과 드롭다운의 선형 쉐브론, 참조 캡처 실측 단위·스테퍼 양식(PD-946). 칸 바로 뒤의 단위 표시(`.dialog-unit`)는 플래그 없이 같은 테두리 상자 안 왼쪽에 값과 붙어 들어가고, 위·아래 쉐브론은 별도 상자·구분선 없이 상자 안 오른쪽 끝 `--stepper-width` 16px 칸에 놓인다 | 칸 높이는 칸 그대로(`--control-height-sm`), 단위 포함 입력 칸 최소 폭 `--control-unit-width`, 쉐브론 열 `--stepper-width` 16px, 글리프 `--stepper-glyph-width` 6px×`--stepper-glyph-height` 3.5px 쉐브론 마스크, 글리프 색 `--stepper-glyph-color` #767676·#aaaaaa, 테두리 `--control-border-width`, 글자 시작 `--control-inset-sm`, 값·단위 왼쪽 정렬 `tabular-nums` | 공통 CSS Grid 필드(`shell.css`, `toolbar.css`)·자체 `number-stepper.js`·스테퍼 쉐브론 마스크 | 높이 24px, 단위 칸 최소 88px, 쉐브론 열 16px, 글리프 6px×3.5px, 테두리 1px, 글자 시작 10px | PD-377, PD-378, PD-475, PD-477, PD-779, PD-946, PD-952 |
| `.slide-wa-grid` `.sheet-table-swatch` | WordArt 스타일 격자(5열)와 표 스타일 5x5 견본 미리 보기 | 간격 `--space-3`, 칸 안쪽 `--space-2` (표 스타일 견본은 그림 크기로 `DRAWN_SIZES` 예외) | 없음(참조 앱에 같은 갤러리 없음) | 해당 없음 | PD-383, PD-389, PD-408, PD-411 |
| `.slide-select-row` `.slide-select-name` `.slide-select-eye` | 선택 창의 개체 줄(눈 단추와 이름) | 간격 `--space-3`, 눈 단추 안쪽 `--space-1`, 글자는 `.dialog-list`의 `--font-size-sm` | 없음(참조 앱의 선택 창은 옆 창) | 해당 없음 | PD-445 |
| `.cp-input-wrap` `.cmd-input` `.cp-input` `.cp-list` | 명령 팔레트 오버레이 입력 칸과 명령 목록 | 높이 `--control-height-sm`, 글자 `--font-size-sm`, 입력 래퍼 안쪽 `--space-5` `--space-6` | 명령 팔레트(참조 앱 셸 오버레이) | 높이 24px, 글자 12px | PD-098, PD-378, PD-383 |
| `.dialog-status-row` `.dialog-status` `.dialog-pdf-note` | 상태·주석 줄 | 최소 높이 `--dialog-status-height`, 글자 `--font-size-sm` | find-dialog.css 59-68, dialogs.css 249-275 | 글자 12px | PD-098, PD-378 |
| `.slide-select-toolbar` `.slide-select-body` `.slide-select-move` `.slide-select-all` `.slide-select-arrow` `.slide-select-list` `.slide-anim-list` `.open-pwd-input` `.open-pwd-btn` | 선택 창·애니메이션 창의 상단 도구줄과 목록, 문서 암호 열기 입력·단추 | 간격 `--modal-select-toolbar-gap` `--modal-anim-toolbar-gap`, 목록 높이 `--modal-select-list-height` `--modal-anim-list-height`, 단추 폭 `--modal-select-all-width` `--modal-select-arrow-width` `--modal-anim-play-width` `--modal-anim-arrow-width`, 글자 `--control-font-size` | 선택 창 384×467·애니메이션 창 367×272·문서 암호 열기 380×152 | 높이 24px, 글자 12px | PD-602 |

| `.slide-cols-row` `.hwp-zoom-label` `.hwp-zoom-field` `.hwp-zoom-box` `.hwp-zoom-unit` `.hwp-nn-heading` `.hwp-nn-kind` `.hwp-nn-label` `.hwp-nn-field` `.hwp-stepper` | 슬라이드 열 대화상자 두 줄과 한글 화면 확대/축소·새 번호로 시작 대화상자의 입력·증감 버튼: 한 상자 안 왼쪽 값·단위(`,` %`)와 오른쪽 끝 쉐브론 | 폭 `--modal-cols-dialog-width`·높이 `--modal-cols-dialog-height`, 입력 폭 `--modal-cols-spacing-width`, 글자 `--font-size-base` | 없음(열은 MS Office 365 기준), 한글 참조 창 230×152·230×202 | 높이 24px, 글자 12px | PD-609, PD-946 |

| `.hwp-tc-label` `.hwp-tc-input` `.hwp-rc-count-label` `.hwp-rc-count-field` `.hwp-rc-choice` `.hwp-rc-caption` `.hwp-rd-choice` `.hwp-rd-caption` `.hwp-stepper` | 한글 표 만들기·줄/칸 추가하기·줄/칸 지우기 대화상자의 입력·증감 버튼·방향 타일: 한 상자 안 오른쪽 끝 쉐브론(PD-946) | 참조 창 242×178·289×399·186×214, 입력 상자 94/99×24, 타일 52×52·40×40, 글자 `--font-size-base`, 버튼 50×24 | 없음(한글 참조 창) | 높이 24px, 글자 12px | PD-613, PD-946 |
| `.sheet-fmt-kind-list` `.sheet-fmt-kind-item` | 셀 서식 표시 형식의 범주 목록 상자와 항목 | 높이 232px, 글자 `--control-font-size`, 선택 바탕 `--ui-selected` | 없음(참조 셀 서식 대화상자 그림) | 글자 12px | PD-516 |
| `.sheet-fmt-format-list` | 셀 서식 표시 형식의 보기 안 형식 목록 | 높이 100%, 글자 `--font-size-sm`, 테두리 없음 | 없음(참조 셀 서식 대화상자 그림) | 글자 12px | PD-516 |
| `.sheet-fmt-align-grid` | 셀 서식 맞춤 탭의 가로·들여쓰기·세로 열 격자 | 열 간격 `--space-4`, 줄 간격 `--space-3` | 없음(참조 셀 서식 맞춤 탭 그림) | 컨트롤 높이 24px | PD-516 |
| `.doc-preset-choice` `.doc-edge-mark` `.sheet-edge-mark` `.doc-line-style` | 테두리·음영 대화상자의 SVG 프리셋 단추, 가장자리 토글 단추, 선 스타일 미리 보기 콤보 | 프리셋 `--border-preset-size`·안쪽 `--border-preset-padding`·아이콘 `--border-preset-icon-size`, 가장자리 `--border-edge-size`·아이콘 `--border-edge-icon-size`, 시트 가장자리 `--border-sheet-edge-size`·아이콘 `--border-sheet-edge-icon-size`, 선 아이콘 `--border-line-icon-width`·`--border-line-icon-height`·미리 보기 시작 `--control-inset-sm` | 참조 테두리 및 음영 대화상자 | 미리 보기 `--border-preview-doc`·`--border-preview-hwp`·`--border-preview-sheet-width`·`--border-preview-sheet-height`, 본문 높이 `--border-dialog-height` | PD-576 |
| `.doc-border-option-dialog` `.doc-page-border-option-dialog` `.doc-option-fields` `.doc-page-option-fields` `.hwp-border-pane` `.hwp-shade-pane` `.hwp-gradient-area` `.eo-option-icon` | 테두리·페이지 테두리 옵션 창, 옵션 필드 격자, 한글 셀 테두리/배경 묶음, 콤보 아이콘 칸 | 창 폭 `--border-option-dialog-width`, 높이 `--border-option-dialog-height`, 선 아이콘 `--border-doc-icon-width`·`--border-doc-icon-height`, 두께 아이콘 `--border-width-icon-width`·`--border-width-icon-height`, 시트 아이콘 `--border-sheet-icon-width`·`--border-sheet-icon-height`, 무늬 아이콘 `--border-hwp-pattern-icon-width`·`--border-hwp-pattern-icon-height`, 한글 들여쓰기 `--border-hwp-indent`, 음영 안쪽 `--border-shade-inset` | 참조 테두리 및 음영·한글 테두리 및 배경 대화상자 | 창 높이 `--border-dialog-window-height`·`--border-dialog-window-height-hwp`, 본문 높이 `--border-dialog-height-hwp`, 가장자리 `--border-edge-hwp` | PD-591 |

| `.doc-inspect-jump-btn` | 문서 검사 결과 줄의 `이동` 단추(기존 단추 모양 유지) | 높이 `--control-height-sm`, 글자 `--control-font-size`, 좌우 안쪽 `--control-padding-x` | 없음(MS Office 365 문서 검사 결과 목록) | 단추 높이 24px, 글자 12px | PD-614 |

| `.sheet-filter-list` | 필터 패널의 값 목록 상자(가상 행) | 글자 `--font-size-sm`, 높이 `--sheet-filter-panel-list-height`, 테두리 `--control-border-width` | 없음(참조 필터 패널 목록 상자) | 글자 12px, 행 22px | PD-615 |
| `.doc-st-fmt-btn` | 스타일 수정 대화상자 서식 도구줄 토글 단추 | 높이 `--modal-style-fmt-btn-size`, 아이콘 `--modal-style-fmt-icon-size`, 글자 `--font-size-xs`, 테두리 `--control-border-width`, 모서리 `--control-radius` | 없음(참조 앱 스타일 수정 서식 도구줄) | 높이 24px, 아이콘 14px | PD-1004 |

한 줄(`.dialog-row`, `.dialog-footer`, `.dialog-btn-group`) 안의 컨트롤은 높이와 위쪽 위치가 같고, 높이는 `--control-height-*`(24px 하나), 글자 크기는 `--control-font-size*`(12px 하나)입니다(라벨은 제외). 열린 대화상자의 어떤 상자도 내용이 넘쳐 잘리지 않습니다.

- **모달 전수 매칭 배치 7(PD-889)**: 문서 창의 날짜 및 시간(`#doc-datetime-dialog`, 창 480×422·제목 32·내용 480×390, 형식 목록 (20,45) 219×281, 언어/달력 종류 콤보 (264,41)/(264,94) 196×24, 아래 단추 `취소` (226,346)·`확인` (308,346) 70×24·`기본값...` (390,346) 70×24)과 각주 및 미주(`#doc-note-dialog`, 창 315×252·제목 32·내용 315×220, `서식` (18,26) 26.5×16과 구획선 (58.5,31.5) 236.5×5, 라디오 (36,52)/(118,52) 70×16, 라벨 (34,78/104/130) 108×16, 콤보 (148,74/126) 147×24, 시작 번호는 한 상자 (148,100) 147×24 안 왼쪽 값과 오른쪽 끝 쉐브론, 아래 단추 (125/185/245,176) 50×24 간격 10)는 `tokens.css`의 `--modal-dt-*`·`--modal-nt-*` 좌표·치수 토큰과 기존 부품 키트 클래스만 쓴다. PD-779·PD-946에 따라 콤보 쉐브론은 toolbar.css 공통 단일 선형 chevron-down(12px)을 유지하고, 단위·스테퍼 칸은 한 상자(높이 `--control-height-sm` 24px) 안 왼쪽에 값과 단위, 오른쪽 끝에 위·아래 쉐브론(별도 상자·구분선 없음)을 두며, 147px 콤보의 가장 긴 선택지가 잘리지 않도록 오른쪽 안쪽만 `--space-2` 4px로 둔다. 색·글꼴은 4-3 콤팩트 토큰을 유지한다.

## 4-3. 컨트롤 크기표: ConsorsOffice 콤팩트 데스크톱 규격 (PD-378, PD-477)

대화상자·스타일 바·도구줄의 모든 컨트롤은 높이 24px, 글자 12px, 테두리 1px, 모서리 2px를 기준으로 한 ConsorsOffice 자체 콤팩트 데스크톱 크기표(`tokens.css`)를 따릅니다. 색은 앱 토큰 그대로(가족 룩)를 유지하고, 아래 "측정" 열은 열린 화면을 WebKit에서 2x로 잰 값입니다.

| 요소 | 토큰 | 기준값 | 산출·규칙 | 측정 |
| --- | --- | --- | --- | --- |
| 칸·콤보·단추 높이 | `--control-height-sm` | 24px | 기본 컨트롤 높이 | 24px |
| 컨트롤 글자 | `--control-font-size` | 12px | 데스크톱 UI 본문 크기 | 12px |
| 글자 시작(왼쪽 안쪽) | `--control-padding-x` | 9px | 10px - 테두리 1px | 9px |
| 상자 컨트롤 글자 시작 인셋(테두리 바깥 왼쪽부터) | `--control-inset-sm` `--control-inset-md` `--control-inset-lg` | 10px / 12px / 16px | 크기 토큰별 하나의 인셋(sm = `--control-border-width` 1px + `--control-padding-x` 9px, md 12px, lg 16px). CSS는 `calc(var(--control-inset-sm) - var(--control-border-width))` 왼쪽 안쪽 | 10px |
| 칸 테두리 두께 | `--control-border-width` | 1px | 단일 1px 프레임 | 1px |
| 칸 모서리 | `--control-radius` | 2px | 앱 크롬 직각 모서리 | 2px |
| 컨트롤 높이 단계 | `--control-height-md` `--control-height-lg` | 28px / 32px | sm 24px 위 중·대형 컨트롤 높이 | 28px / 32px |
| 쉐브론 글리프 크기 | `--chevron-glyph-sm` `--chevron-glyph-md` | 12px / 16px | 24 viewBox 선형 쉐브론, 24px 컨트롤은 sm | 12px / 16px |
| 쉐브론 칸 폭 | `--chevron-slot` | 16px | 콤보 오른쪽 쉐브론 열 | 16px |
| 콤보 캐럿 | `--chevron-glyph-sm` | 12px | toolbar.css 공통 단일 선형 chevron-down, 위·아래 쌍 쉐브론 금지 | 12px |
| 콤보 끝 안쪽(쉐브론 오른쪽) | `--picker-padding-end` | 5.5px | 오른쪽 프레임 여백(쉐브론 칸 중심 14.5px) | 5.5px |
| 콤보 글자와 쉐브론 사이 | `--picker-text-gap` | 5px | 글자·아이콘 최소 간격 | 5px |
| 단위 포함 칸 최소 폭 | `--control-unit-width` | 88px | 값·단위 입력 상자 최소 폭(스테퍼 열은 상자 안에 포함) | 88px |
| 스텝퍼 쉐브론 열 | `--stepper-width` | 16px | 입력 박스 안 오른쪽 끝 위·아래 쉐브론 열 폭(별도 상자·간격·구분선 없음) | 16px |
| 스텝퍼 글리프 | `--stepper-glyph-width` `--stepper-glyph-height` | 6px / 3.5px | 참조 캡처 12×7 raw 픽셀(2x 환산 6×3.5px) 쉐브론 마스크 상자(위·아래 단추 가운데) | 6px / 3.5px |
| 스텝퍼 글리프 색 | `--stepper-glyph-color` | #767676 | 라이트 #767676, 다크 모드 값은 `tokens.css`의 어두운 테마 토큰 | rgb(118, 118, 118) |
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
| 박스 너비 토큰(짧은) | `--control-width-sm` | 88px | 숫자·단위·스테퍼 필드, 숫자만 있는 열. `--control-unit-width`가 이 토큰을 가리킨다 | 88px |
| 박스 너비 토큰(중간) | `--control-width-md` | 136px | 콤보 기본값(참조 캡처 2x 환산 136px). 긴 선택지 콤보는 와이드 창·도구줄·리본에서 `--control-width-lg`, 좁은 창에서 `--control-width-full`(PD-960·PD-991·PD-994) | 136px |
| 박스 너비 토큰(넓은) | `--control-width-lg` | 200px | 와이드 대화상자·도구줄·리본의 긴 선택지 콤보(실측 최소 191px→8px 격자 200px, PD-994) | 200px |
| 박스 너비 토큰(전체) | `--control-width-full` | 100% | 이름·긴 텍스트 필드와 좁은 대화상자의 긴 선택지 콤보가 행/컨테이너 너비를 채운다(PD-960·PD-991·PD-994) | 100% |
| 라벨 열 너비(상자 시작까지) | `--dialog-label-column` `--label-control-gap` | 125px | 라벨 열 125px + 간격 8px = 133px(참조 캡처 2x 환산 실측), 같은 모달의 라벨 오른쪽 끝과 박스 시작선을 맞춘다 | 125px |
| 색 칩 너비 | `--dialog-swatch-width` | 58px | 색 선택 단추 예외 폭(안쪽 9px×2 + 칩 22px + 간격 4px + 쉐브론 12px + 테두리 1px×2) | 58px |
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
- **모달 전수 매칭 14배치(PD-599)**: 문서 창의 스타일 편집(`#doc-style-edit-dialog`, 420px·`속성`/`서식` 구획·미리 보기), 목차 삽입(`#doc-toc-dialog`, 434px)과 참조 목차 업데이트 창(`#doc-toc-update-dialog`, 434×223), 필드 삽입(`#doc-field-dialog`, 420px·범주/필드 이름 목록·필드 속성·필드 코드)은 `tokens.css`의 `--modal-style-*`·`--modal-toc-*`·`--modal-fld-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 단위 칸은 숫자 칸 바로 뒤의 `.dialog-unit`을 `number-stepper.js`가 상자 안 왼쪽에 넣고, 증감 쉐브론은 상자 안 오른쪽 끝에 둔다(PD-946). 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.
- **모달 전수 매칭 14배치 참조 앱 기준 재작업(PD-1004)**: 담당 네 창을 참조 앱 공식 한국어 문구·실캡처 구조에 맞춰 재작업했다. 스타일 수정(`#doc-style-edit-dialog`, 폭 512px)은 속성 4행(`이름(N):`·`스타일 형식(T):`·`스타일 기준(B):`·`다음 단락의 스타일(S):`), 서식 2줄 도구줄(글꼴·크기·굵게/기울임꼴/밑줄·글꼴 색·맞춤 4·줄 간격 3프리셋·단락 간격 2·들여쓰기 2), 이전/예시/다음 단락 미리 보기, 서식 요약 상자, `스타일 갤러리에 추가(Q)` 옵션, `서식(O)` 드롭다운(`글꼴(F)…`·`단락(P)…`)을 실제 동작과 연결했다. 목차(`#doc-toc-dialog`, 폭 500px)는 인쇄/웹 실시간 미리 보기, `페이지 번호 표시(S)`·`페이지 번호를 오른쪽에 맞춤(R)`·`탭 채움선(B):`(없음/점선/파선/실선)·`페이지 번호 대신 하이퍼링크 사용(H)`, `일반` 구획(`서식(T):` 7종·`수준 표시(L):` 1~6 한 상자 스테퍼)을 실제 목차 생성에 연결했다. 필드(`#doc-field-dialog`, 폭 600px)는 3열(`필드 선택`의 `범주(C):` 콤보·`필드 이름(F):` 목록, `필드 속성`, `필드 옵션`), `업데이트 시 서식 유지(P)`(`\* MERGEFORMAT`), 좌하단 `필드 코드(C)`/`코드 숨기기(H)` 토글을 연결했다. 목차 업데이트(`#doc-toc-update-dialog`, 434×189)는 안내 문구 띄어쓰기를 `목차를 업데이트합니다.`로 교정했다. 네 창 모두 푸터 `취소`→`확인` 단일 표준, `--control-inset-sm` 10px, 단일 chevron-down 콤보, 라벨 간격 옆 8px·위 10px을 유지하며 기능이 없는 요소는 더미로 넣지 않았다.

- **모달 전수 매칭 14배치 스타일 미리 보기·하단 옵션 보완(PD-1010)**: 스타일 수정(`#doc-style-edit-dialog`)의 미리 보기 상자(`.doc-st-preview-box`, `--modal-style-preview-height` 168px)를 흐림 처리한 `이전 단락` 반복 2줄 + 스타일이 실시간 적용되는 `샘플 텍스트` 반복 2~3줄 + 흐림 처리한 `다음 단락` 반복 2줄의 3단락 구조로 개선했다. 하단 옵션(`.doc-st-bottom-opts`)을 2행 2열 격자로 확장해 1행 `스타일 갤러리에 추가(S)`·`자동으로 업데이트(U)`, 2행 `이 문서만(D)`·`이 서식 파일을 사용하는 새 문서` 라디오를 배치하고 `eoWordMeta.styles`(`qFormat`·`autoUpdate`·`scope`)와 실시간 서식 요약에 배선했다(엔진 `w:autoRedefine`·서식 파일 저장은 미구현). 기존 PD-1004 컨트롤·인셋 10px·너비 토큰·단일 chevron-down·라벨 간격·푸터 `취소`→`확인` 규칙을 유지한다.
- **모달 전수 매칭 21배치(PD-608)**: 시트 연속 데이터(`#sheet-series-dialog`, 423×237·100px 단추), 하이퍼링크 삽입(`#sheet-link-dialog`, 415×350·3탭·73/50px 단추), 이동(`#sheet-goto-dialog`, 391×336·목록 371×200·68.5px 단추)은 `tokens.css`의 `--modal-series-*`·`--modal-slink-*`·`--modal-goto-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.

- **모달 전수 매칭 24배치(PD-612)**: 시트 표 만들기(`#sheet-table-dialog`, 298×151·238px 입력·100px 단추), 이동 옵션(`#sheet-special-dialog`, 522×323·두 열 옵션·66px 단추), 사용자 지정 자동 필터(`#sheet-filter-dialog`, 420px·내용 폭 조건 콤보)는 `tokens.css`의 `--modal-tbl-*`·`--modal-sp-*`·`--modal-flt-*` 치수 토큰과 기존 부품 키트 클래스만 쓴다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.

- **모달 전수 매칭 15배치(PD-601, PD-934·PD-955·PD-967·PD-995·PD-999 재작업)**: 문서의 단(`#doc-columns-dialog`, 478px 폭·참조 앱 구조), 문서 보호(`#office-password-dialog`, 380×240 창·380×208 내용), 열기 암호(`#office-open-password-dialog`, 380×152 창·380×120 내용)는 `tokens.css`의 `--modal-doc-title-height`(32px 제목 줄)·`--modal-col-*`·`--modal-pwd-*`·`--modal-openpwd-*` 치수 토큰과 기존 부품 키트 클래스(그룹 틀·아이콘 라디오 카드·스텝퍼·칸·단추)만 쓴다. PD-995로 단 대화상자는 `미리 설정`(동일 크기 38×40 중립 페이지 외곽선+11줄 검정/회색 텍스트 줄 SVG 5종·파란 줄 없음·선택 시 안쪽 2px 파란 테두리만·라벨 아이콘 아래 중앙·균등 간격 한 줄), `단 개수:`+`경계선 삽입`, `너비와 간격`(`단 번호:`·`너비:`·`간격:` 표와 `단 너비 동일` 체크)·`미리 보기`(오른쪽), `적용 대상:`+`새 단 시작` 구조로 재구성했고, PD-999로 전 포맷 단일 푸터 표준에 맞춰 하단 단추 순서를 `취소`→`확인`으로 통일했다(기본 포커스·Enter 동작은 `확인` 유지). 적용 대상 콤보 캐럿은 화면별 덮개 없이 공통 `--chevron-down-mask` 단일 12px chevron-down이다. PD-955로 단 개수·너비·간격 필드는 한 테두리 상자에 값·단위 왼쪽·위아래 쉐브론을 상자 안 오른쪽 끝에 두고(별도 20×24 회색 상자·구분선 없음), 숨김 호환 `mm` 필드도 같은 양식으로 값·단위를 왼쪽에 붙인다. PD-967로 세 창의 박스 너비는 공통 `--control-width-*` 토큰으로 규격화한다: 숫자·단위 칸(`#doc-col-count`, `너비와 간격` 표 `mm` 칸, 숨김 호환 `mm` 칸)은 `--control-width-sm`(88px), 콤보(`#doc-col-apply-to`와 숨김 `#doc-col-narrow`)는 `--control-width-md`(136px, 참조 캡처 실측), 긴 텍스트(암호 입력)만 `--control-width-full`(100% 행 컨트롤 칸)을 쓰며 같은 모달 안 라벨 열과 박스 시작·끝 정렬선을 맞춘다. 세 창의 입력·콤보·스테퍼 값은 모두 상자 왼쪽에서 10px(`--control-inset-sm` 공통 인셋)에서 시작한다. 라벨-컨트롤 간격은 공통 `--label-control-gap`(옆 8px)·`--label-control-gap-above`(위 10px) 토큰 안에 들고 라벨은 오른쪽 정렬한다. PD-1033으로 `너비와 간격` 표 머리글(`너비:`, `간격:`)도 같은 위 라벨 토큰 10px을 쓰고, `scripts/webkit-dom/label-gap.mjs`의 `collectLabelGaps`가 `table th` 머리글과 같은 열의 컨트롤을 위 라벨 쌍으로 측정·판정한다. PD-1066으로 문서 전체 3단 이상 편집기 그리드는 단 사이 간격을 각각 고정 트랙으로 그려 개별 `gapsMm`을 화면에 반영하고, 적용 대상 콤보는 화면별 패딩 덮개 없이 공통 `toolbar.css` 트리거 규칙(`--control-padding-x` 9px)을 쓴다. 구역 블록의 3단 이상 개별 간격은 `[data-eo-col-section]` 그리드 래퍼로 간격 트랙을 그려 화면에 반영하고(PD-1076), 2단·균등 다단 구역 블록은 `column-gap` 1값 CSS 다단을 유지한다. 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 규격을 유지한다.

## 4-8. 컨트롤 해부학 공통 규칙

목록 펼침과 값 증감은 화면마다 따로 그리지 않고 이 공통 규칙 하나를 씁니다. 수치는 `tokens.css`와 `scripts/test-control-anatomy-core.mjs`가 검증합니다.

- 드롭다운·리본·메뉴 글리프는 24 viewBox 선형 chevron 하나만 씁니다. 펼침은 path `M5.5 9L12 15.5L18.5 9`, 오른쪽은 `M9 5.5L15.5 12L9 18.5`이며 stroke 1.75, round cap/join입니다. 콤보 상자(`.custom-select-arrow::before`)도 공통 `--chevron-down-mask`의 단일 선형 chevron-down을 `--chevron-glyph-sm`(12px)로 그리며 위·아래 쌍 쉐브론(`--combo-caret-mask`·`--combo-caret-size`)은 쓰지 않습니다(PD-779, QA 결정 2026-12-25). HWP 오버레이 번들의 콤보 CSS도 같은 12px 단일 선형 쉐브론을 씁니다.
- 단위·스테퍼 칸은 참조 캡처 실측(PD-946)을 따릅니다. 참조 캡처는 1장(1268×574 PNG)이고 상자 272×56 raw px, 테두리 2 raw px, 안쪽 33,32,31·테두리 136,135,133·바탕 45,45,45, 값·단위 242,242,241(숫자와 단위 같은 크기·색), 쉐브론 12×7 raw px·2 raw px 획을 보였습니다. DPR이 파일에 적히지 않아 2x 환산(상자 136×28 CSS px, 테두리 1px, 쉐브론 6×3.5px)은 가정이며 픽셀 동일성은 주장하지 않습니다. 공통 규칙은 한 테두리 상자(`--control-border-width`, `--control-radius`, `--color-surface`) 안 왼쪽에 값과 단위를 붙여 두고(예 `0자`, `0줄`), 오른쪽 끝 `--stepper-width` 16px 열에 위·아래 쉐브론을 쌓습니다. 별도 스테퍼 상자·구분선·입력 상자와의 간격(`--stepper-gap`·`--stepper-radius`·`--stepper-divider-*`·`--stepper-fill-bg*`·`--stepper-glyph-offset-*` 토큰과 `::after` 구분선)은 없습니다. 위·아래 단추 글리프(`.eo-stepper-button .eo-chevron`, `.sb-step-btn .eo-chevron`, HWP `.hwp-step::before`)는 `--stepper-up-mask` `M1.08 6.17L6 0.83L10.92 6.17`·`--stepper-down-mask` `M1.08 0.83L6 6.17L10.92 0.83`, viewBox `0 0 12 7`, `fill='none'`, `stroke='black'`, `stroke-width='1.66'`, round cap/join인 쉐브론을 `--stepper-glyph-width` 6px×`--stepper-glyph-height` 3.5px로 그립니다. 두 마스크 토큰은 `toolbar.css`와 HWP `eo-overrides.css`에 각 1번씩 정의하고, 글리프 색은 `--stepper-glyph-color`(라이트 #767676·다크 #aaaaaa)이며 화면별 덮개로 다시 그리지 않습니다. 콤보 캐럿(`--chevron-down-mask` 단일 선형 chevron-down, 12px)은 스테퍼 쉐브론과 서로 다른 마스크 토큰입니다(PD-779, PD-946). 이 두 토큰 밖의 채운 삼각형 마스크·테두리 삼각형·세 점 폴리곤은 쓰지 않습니다.
- 라벨과 컨트롤 사이는 공통 간격 토큰 하나만 씁니다(PD-912). 옆 배치에서는 라벨 글자 오른쪽 끝에서 컨트롤 상자 왼쪽 끝까지 `--label-control-gap` 8px, 위 배치에서는 라벨 글자 아래에서 컨트롤 위까지 `--label-control-gap-above` 10px이며, 라벨 글자 끝은 상자 폭이 아니라 실제 글자 경계로 잽니다. 공통 `.dialog-row`·`.dialog-grid`·`.find-row`와 라벨 열이 이 토큰을 쓰고, 화면별로 `left`·`margin`·`gap`을 덧대어 간격을 넓히지 않습니다. HWP 오버레이의 `apps/hwp-studio/src/eo-overrides.css`도 같은 두 토큰을 정의하고 `.hwp-tc-label`·`.hwp-zoom-label`·`.hwp-nn-label`·`.hwp-rc-count-label`이 같은 간격을 씁니다. `scripts/webkit-dom/label-gap.mjs`의 `collectLabelGaps`가 열린 대화상자의 모든 라벨-컨트롤 쌍을 옆·위로 나눠 재고 `scripts/webkit-dom/dialog-layout.mjs`의 레이아웃 가드가 토큰을 넘는 쌍을 실패로 처리하며, `scripts/audit-label-gap.mjs`가 전 모달을 감사합니다.
- 크기 토큰은 쉐브론 글리프 sm 12px(`--chevron-glyph-sm`), md 16px(`--chevron-glyph-md`), 쉐브론 칸 16px(`--chevron-slot`), 스텝퍼 쉐브론 열 16px(`--stepper-width`)·글리프 6×3.5px(`--stepper-glyph-width`·`--stepper-glyph-height`), 컨트롤 높이 sm 24px(`--control-height-sm`)·md 28px(`--control-height-md`)·lg 32px(`--control-height-lg`)입니다.
- 콤보 상자는 CSS Grid `minmax(0, 1fr) var(--chevron-slot)`, 세로 가운데 맞춤, 왼쪽 안쪽 `calc(var(--control-inset-sm) - var(--control-border-width))` 9px, 오른쪽 안쪽 `--picker-padding-end` 5.5px, 글자와 쉐브론 사이 `--picker-text-gap` 5px이며 값은 왼쪽 정렬과 말줄임을 씁니다.
- 상자 컨트롤(입력·텍스트 영역·콤보·스테퍼·단위 필드·HWP 필드)의 글자 시작 인셋은 컨트롤 종류가 아니라 크기 토큰이 정합니다(PD-952). 상자 왼쪽 바깥 테두리에서 글자 시작까지가 `--control-inset-sm` 10px(높이 24px), `--control-inset-md` 12px(28px), `--control-inset-lg` 16px(32px)이고, 공통 CSS는 왼쪽 안쪽에 `calc(var(--control-inset-sm) - var(--control-border-width))`를 씁니다. 화면별 `padding-left`·`padding` 덧칠은 쓰지 않습니다. 예외는 세 가지뿐입니다: (a) 표·격자 셀 내부 편집기(테두리 없는 셀 편집기, 오른쪽 정렬 숫자 열 포함)는 상자 컨트롤이 아니며 오른쪽 정렬을 유지합니다, (b) 앞 아이콘이 있는 상자(시트 필터 검색, 명령 팔레트, 줄 간격)는 아이콘이 인셋 토큰에서 시작하고 글자는 아이콘 뒤에서 시작합니다, (c) 선 스타일처럼 아이콘 미리 보기만 보이는 콤보는 미리 보기 아이콘이 인셋 토큰에서 시작합니다. `scripts/webkit-dom/box-inset.mjs`의 `collectBoxInsets`·`analyzeBoxInsets`가 글자 시작 x에서 상자 왼쪽 x를 뺀 값을 재고 `scripts/webkit-dom/dialog-layout.mjs`·`control-gallery.mjs`의 런타임 가드가 같은 규칙을 적용하며, `scripts/design-guard.mjs`의 `boxInsetViolations`가 정적 CSS를 검사하고 `scripts/webkit-dom/audit-box-inset.mjs`가 전 모달·리본·갤러리를 라이트·다크로 감사합니다.
- 숫자 칸 값은 단위·스테퍼 양식에서 왼쪽 정렬과 `tabular-nums`를 쓰며 값과 단위가 왼쪽에서 붙습니다(PD-946).
- 상자 컨트롤의 너비는 내용 종류별 공통 토큰 하나만 씁니다(PD-960, PD-994). 숫자·단위·스테퍼 필드는 `--control-width-sm` 88px, 일반 콤보는 `--control-width-md` 136px, 와이드 대화상자·도구줄·리본의 긴 선택지 콤보는 `--control-width-lg` 200px, 이름·긴 텍스트와 좁은 대화상자의 긴 선택지 콤보는 `--control-width-full` 100%입니다. 참조 캡처 1장(1268×574 PNG, 2x 가정)은 대화상자 634 CSS px, 모든 상자 9개 136×28 CSS px(콤보 3개·숫자/단위/스테퍼 6개), 왼쪽/오른쪽 열 박스 시작선 157/477 CSS px·끝선 293/613 CSS px(열 안 편차 0), 라벨 글자 시작에서 박스 시작까지 133 CSS px를 보였다. 같은 모달의 첫 라벨 열은 `--dialog-label-column` 125px을 쓰고 간격 `--label-control-gap` 8px과 합쳐 133px이 됩니다. 공통 라벨 열은 `flex: 0 0 auto`와 `width`만 정하고, 화면별 라벨 폭이 있는 대화상자는 그 폭을 우선합니다. 박스 시작선은 같은 열에서 맞추고, 같은 너비 토큰을 쓰는 상자의 끝선을 맞춥니다. 다른 내용 종류가 한 열에 섞이면 끝선 차이는 토큰 값 차이(88px·136px·200px)입니다. 좁은 2열 대화상자(문서·슬라이드 단락)는 콤보도 `--control-width-sm` 88px을 써서 두 열의 시작·끝선을 맞춥니다. 예외는 격자 셀 편집기, 색 칩(`--dialog-swatch-width` 58px), 앞 아이콘 상자, 아이콘 미리 보기 콤보 네 가지입니다. `scripts/design-guard.mjs`의 `boxWidthViolations`와 `scripts/webkit-dom/box-width.mjs`의 `collectBoxWidths`·`analyzeBoxWidths`가 정적 CSS와 열린 화면을 같은 토큰·허용 오차(토큰 0.5px, 정렬 1px)로 검사하고 `scripts/webkit-dom/audit-box-width.mjs`가 라이트·다크 전수 감사를 돕니다.
- 스테퍼 위·아래 단추는 입력 박스 안 오른쪽 끝 `--stepper-width` 16px 열에 두 개를 쌓고, 반투명 상자·구분선·테두리 없이 투명 바탕에 `--stepper-glyph-width` 6px×`--stepper-glyph-height` 3.5px 쉐브론을 각 단추 가운데에 둡니다. 선형 쉐브론 마스크(`--chevron-*`)나 찌그러진 mask-size·회전·서브픽셀 translate를 쓰지 않습니다.
- 단위(mm/pt/cm/%/°·자·줄 등)는 값과 같은 테두리 상자 안 왼쪽에서 값 바로 뒤에 붙습니다. `number-stepper.js`가 숫자 칸 바로 뒤의 `.dialog-unit`(페이지 인스펙터의 `.pages-insp-unit.dialog-unit` 포함)을 항상 `.eo-stepper` 안으로 넣고, 크기 도구줄(`.sb-size-group`)·줄 간격(`.sb-ls-group`)도 한 상자 안에 값·단위(또는 콤보)·쉐브론을 두며, 한글 확대/축소·표 만들기·줄/칸 추가하기·새 번호·글자 모양(`.hwp-unit-field`, PD-992) 대화상자도 같은 상자 안 규칙을 씁니다. 화면별 `data-unit-inside` 플래그나 바깥 단위·오른쪽 테두리 단위 배치는 쓰지 않습니다.
- 콤보·셀렉트·스테퍼·단위 입력 박스의 높이는 `--control-height-sm` 24px·`--control-height-md` 28px·`--control-height-lg` 32px 중 하나만 씁니다. 높이를 `auto`나 다른 px 값으로 덮어쓰지 않습니다.
- 2줄 라벨 큰 단추(`.eo-ribbon-btn-multiline`·`.eo-home-btn-multiline`)는 74px 단추 높이와 80px 리본 높이를 유지하도록 아이콘 `--ribbon-btn-multiline-icon-size`(24px)와 라벨 줄높이 `--ribbon-btn-multiline-label-line-height`(12px)를 씁니다. 버튼 내용 높이 66px = 아이콘 24 + 라벨 위 간격 2 + 두 줄 24 + 캐럿 간격 2 + 캐럿 12에 2px 여유가 남아 캐럿이 버튼 안쪽에 들어오고 넘침은 0입니다. 홈 라벨은 `white-space: pre-line`으로 줄바꿈을 표시합니다.
- 콤보 컨트롤의 오른쪽 끝 안쪽 여백은 `--picker-padding-end` 5.5px, 메뉴 하위 항목의 오른쪽 여백은 8px(`--space-4`)이며 하위 화살표는 세로 가운데의 고정 슬롯에 둡니다.
- 리본 분할 단추(`.eo-ribbon-btn`·`.eo-home-btn`)의 캐럿은 아이콘·글자 바로 아래 가운데에 둡니다. 글자·아이콘 하단에서 캐럿 상단까지의 간격은 `--ribbon-caret-gap`(2px) 하나이며, 두 단추는 안쪽 flex `gap: 0`과 라벨 위 `--ribbon-btn-gap`을 쓰고 캐럿은 `margin-top: var(--ribbon-caret-gap)`을 씁니다. 리본 캐럿의 절대 `right`/`bottom` 고정은 0개입니다.
- 메뉴 하위 항목(`.md-sub`)은 오른쪽 끝 고정 슬롯 `--chevron-slot` 16px에 공통 선형 `chevron-right`(`--chevron-glyph-md` 16px)를 세로 가운데로 두고 `margin-left: auto`로 오른쪽 끝에 붙입니다. 모든 `.md-sub`는 직접 자식 `.md-arrow`를 가지며, HWP 오버레이 `.md-arrow::before`도 같은 슬롯과 공통 마스크를 씁니다.
- **모달 전수 매칭 배치30 후속(PD-1000·PD-1035·PD-1068·PD-1077) · 참조 앱 기준 재작업(PD-996)**: PD-951·PD-965의 SHEET 세 대화상자를 참조 앱 구조·문구·흐름에 맞춰 재정렬하고, PD-1000에서 오프라인 비활성 `사용 권한(E)...` 단추를 제거하며 세 창 푸터를 전 포맷 단일 표준(`취소`가 `확인`보다 왼쪽)으로 맞추었으며, PD-1035에서 MS Office 365 한국어 실캡처 문구(`셀 참조`, `암호로 잠금을 해제한 범위(R):`, `범위 변경`, `시트 보호(O)...`)로 정합했고, PD-1068에서 세 창의 접근키 문자를 `.dialog-key` 밑줄과 명시적 `data-accesskey`로 통일하고 범위 목록 키보드 이동·기본 제목 중복 회피·암호·편집·삭제·자동 저장 복원 회귀 시험을 고정했다. PD-1077은 시각·치수·문구를 바꾸지 않고 보호 범위의 ODS `settings.xml` `EoProtectedRanges` 왕복(이름·셀 참조·키·알고리즘·`descriptor`, 시트 재보호 시 범위 보존, 이름 관리자와 분리), 미지원 다이제스트 `지원하지 않는 암호 방식` 오류·잠금 유지, 2단계 암호 확인 취소 시 편집 창·입력 유지·미커밋을 시험으로 고정했고 2x 캡처·실측에서 겹침·잘림·정렬 편차 0을 재확인했다. 범위 편집 허용(`#sheet-ranges-dialog`, 폭 460px, 좌우 여백 20px, 라벨 `시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(R):`, `제목`·`셀 참조` 2열 목록 `=$A$1:$C$5` 표시, 우측 `새로 만들기(N)...`·`수정(M)...`·`삭제(D)` 단추 `--control-width-md` 136px, 좌하단 `시트 보호(O)...`, 하단 `취소`(롤백)→`적용(A)`→`확인`), 새 범위·범위 변경(`#sheet-range-edit-dialog`, 폭 320px·내용 280px, 3필드 `제목(T):`·`셀 참조(R):`·`범위 암호(P):`, `취소`→`확인`, 암호 확인은 확인 후 별도 `#sheet-password-dialog` 2단계로 분리), 암호·암호 확인(`#sheet-password-dialog`, 폭 300px·내용 260px, 제목 `시트 보호 해제`·`통합 문서 보호 해제`·`범위 잠금 해제`·`암호 확인`과 라벨 `암호(P):`·`암호 다시 입력(P):` 비중복, `취소`→`확인`)은 모두 라벨/입력 왼쪽 정렬선 편차 0px, 위 라벨 간격 `--label-control-gap-above` 10px, 입력 글자 시작 인셋 `--control-inset-sm` 10px 단일, 너비 토큰 `--control-width-sm` 88px·`--control-width-md` 136px·`--control-width-lg` 200px·`--dialog-label-col-width` 125px 및 긴 텍스트 전체 너비를 따른다. 세 창에는 콤보·단위·스테퍼·SVG 아이콘이 없다.
- **모달 전수 매칭 배치30 입력 인셋·너비(PD-965)**: `#sheet-range-edit-dialog`·`#sheet-password-dialog` 입력은 크기 토큰별 단일 글자 시작 인셋 `--control-inset-sm` 10px(바깥 왼쪽 테두리 기준, `calc(var(--control-inset-sm) - var(--control-border-width))`)를 쓰고 화면별 입력 패딩 토큰을 두지 않는다. `--control-inset-md` 12px·`--control-inset-lg` 16px는 28px·32px 높이 상자용 토큰이다. 입력 4개는 이름·긴 텍스트 필드라 내용 전체 너비 토큰 `--sheet-range-edit-input-width` 280px·`--sheet-password-input-width` 260px을 쓰고, 숫자·단위·콤보·스테퍼 컨트롤은 0개다. 위 라벨 간격은 PD-912 `--label-control-gap-above` 10px를 유지한다(치수는 PD-996 기준 갱신).
- **모달 전수 매칭 배치30(PD-951)**: 시트 범위 편집 허용(`#sheet-ranges-dialog`), 새 범위·범위 변경(`#sheet-range-edit-dialog`), 시트 보호 해제·암호 확인(`#sheet-password-dialog`)은 `tokens.css`의 `--sheet-ranges-*`·`--sheet-range-edit-*`·`--sheet-password-*` 토큰과 기존 부품 키트 클래스만 쓰고 PD-996에서 참조 앱 3필드·2단계 암호 확인·트랜잭션 목록 구조로, PD-1035에서 MS Office 365 한국어 실캡처 문구로 갱신했다. 테두리는 inset 그림자로 그려 내용 좌표를 밀지 않고, 색·글꼴·24px 컨트롤·12px 글자는 4-2·4-3 콤팩트 규격을 유지한다. 위 라벨 간격은 PD-912 `--label-control-gap-above` 10px, 입력 글자 시작 인셋은 PD-965 `--control-inset-sm` 10px, 라벨/입력 정렬선 편차는 0px다. 세 창에는 콤보·숫자 입력·단위·스테퍼·캐럿·SVG 아이콘이 없다.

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
- **스타일 수정 완전 번들(PD-1069)**: `#doc-style-edit-dialog`의 `스타일 갤러리에 추가(S)`(`qFormat=false`면 갤러리 타일 숨김)·`자동으로 업데이트(U)`(직접 서식 변경을 스타일 정의에 접어 같은 스타일 문단에 재적용)·`이 문서만(D)`/`이 서식 파일을 사용하는 새 문서`(공유 저장소 `eoWordTemplateStyles`와 새 문서 적용)를 실제 모델·저장·DOCX 왕복(`w:autoRedefine`·`w:qFormat`·`w:type`·`eo:scope="template"`)에 연결했다. PD-1010 미리 보기 구조와 PD-1004 양식·인셋·너비·푸터 규칙을 유지한다.
- **서식(O) 하위 7종(PD-1073)**: 스타일 수정 대화상자의 `서식(O)` 메뉴를 9항목으로 넓히고 탭·테두리·언어·프레임·번호 매기기·바로 가기 키·텍스트 효과 하위 대화상자(`.doc-st-subdialog`, 폭 토큰 `--modal-st-subdialog-width` 420px·라벨 열 `--modal-st-subdialog-label-col` 132px)를 추가했다. 공통 인셋 10px·내용 종류별 너비 토큰·단일 chevron-down·라벨 간격·푸터 `취소`→`확인` 규칙을 따르고, 각 값은 스타일 모델과 DOCX 왕복에 저장된다.
- **스타일 수정 잔여 정합(PD-1078)**: `#doc-style-edit-dialog`의 `스타일 형식:`·`스타일 기준:` 라벨과 편집 중 형식 잠금, 이름 변경 시 `basedOn`·`nextStyle` 참조와 문단·서식 파일 저장소 이동을 보완했다. 탭 대화상자 맞춤에 `소수점`·`세로 막대`(DOCX `w:tab w:val="bar"`·세로 규칙선)를 추가하고, 텍스트 효과 서식 창(`#doc-textfx-dialog`)을 `텍스트 채우기 및 윤곽선`·`텍스트 효과` 두 구획과 `너비:` 행 구조로 맞췄다. PD-1004/1010/1069/1073 규칙을 유지한다.
