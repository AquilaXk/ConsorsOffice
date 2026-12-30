# 한글(HWP/HWPX) 창 공식 메뉴 대조표

기준은 참조 앱의 한국어판 HWP 워드프로세서 메뉴(메뉴 ▸ 명령, 주요 대화상자)다. 읽는 법과 상태 정의는 [`../office-parity.md`](../office-parity.md)에 있다. 한글 창은 rhwp 편집기 번들(`apps/hwp-studio/`와 고정된 rhwp 체크아웃)이 메뉴를 그리고, 우리 쪽 문구 정리는 `apps/hwp-studio/src/command/official-shortcuts.ts`가 한다. 근거 칸의 `편집기`는 번들의 메뉴 정의(`index.html`)를 뜻한다.

공식 문구: 공식 온라인 도움말의 메뉴 쪽(파일·편집·보기·입력·서식·표·보안·검토·도구, 쪽 탭)이 메뉴 항목 목록을 그대로 싣는다. 2026-12-04(PD-440)에 이 목록으로 이 표의 행을 모두 다시 대조했다(출처 37~49). 도움말 목록은 구판 메뉴 구조라 새 판에만 있는 항목(`새 메모` 등)은 새 판 도움말 쪽으로 확인했다. 확인하지 못한 문구가 우리 문구와 다르면 `≠?`로 표시했다. 2026-12-05(PD-459)에 남은 `≠?` 3행을 공식 도움말(출처 66~68)로 확정해 `≠?`가 없다.

| 탭/그룹 | 공식 명령 | 우리 문구 | 상태 | 근거 | 메모 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| 파일 | 새 문서 | 새 문서 | 같음 | `apps/hwp-studio/index.html` | 공식 이름 확인(출처 37). `새로 만들기`에서 바꿈(PD-440) |
| 파일 | 새 탭 | 새 탭 | 일부 | `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs`, `crates/consorsoffice-desktop/src/native_menu/items_hwp.rs`, `crates/consorsoffice-app/ui/native-menu-hwp.js`, PD-1116 | 공식 이름 확인(출처 37). 편집기 파일 메뉴의 `file:new-tab`(Ctrl+T)과 `#document-tab-bar`가 문서 탭을 만든다. 새 탭은 현재 문서를 `exportHwp()`로 메모리에 보관하고 `create-new-document` 이벤트로 빈 문서를 연 뒤 탭을 추가하며, 탭 전환은 `open-document-bytes`·`create-new-document` 완료 이벤트로 현재 문서를 바꿔치기한다. 탭 목록은 편집기 창 안의 메모리 상태라 앱을 다시 열면 복원되지 않고, 탭마다 저장 확인 대화상자를 따로 띄우지 않으며, 셸의 `새 문서`(`new`)는 여전히 새 창을 연다 |
| 파일 | 문서마당 | 문서마당 | 일부 | `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `apps/hwp-studio/src/styles/modal-dialogs.css`, PD-1116 | 공식 표기는 붙여 쓴 `문서마당`(출처 37). 편집기 파일 메뉴의 `file:document-madang`이 `TemplateGalleryDialog`(`mb-template-cards`)를 열어 기본 서식 5종(빈 문서·업무 보고서·회의록·이력서·기안문)을 카드로 보여 주고, 고른 서식을 새 문서에 적용해 새 탭으로 연다. 외부 서식 파일·온라인 서식 목록은 포함하지 않는다 |
| 파일 | 불러오기 | 불러오기 | 같음 | `apps/hwp-studio/index.html` | 공식 이름 확인(출처 37). `열기`에서 바꿈(PD-440) |
| 파일 | 저장하기 | 저장하기 | 같음 | `apps/hwp-studio/index.html` | 공식 이름 확인(출처 37). `저장`에서 바꿈(PD-440) |
| 파일 | 다른 이름으로 저장하기 | ≠ 다른 이름으로 저장 (HWP)…·(HWPX)… | 같음 | 편집기 `file:save-as` | 형식을 메뉴에서 나눈다. 공식 이름 확인(출처 37). 항목 둘로 갈라 구성이 다름 |
| 파일 | 문서 닫기 | 문서 닫기 | 같음 | `apps/hwp-studio/index.html` | 공식 이름 확인(출처 37). `닫기`에서 바꿈(PD-440) |
| 파일 | 미리 보기 | 미리 보기 | 같음 | 편집기 | 공식 이름 확인(출처 37) |
| 파일 | 인쇄 | 인쇄… | 같음 | ui/hwp-print.js | 공식 이름 확인(출처 37) |
| 파일 | 문서 정보 | 문서 정보 | 일부 | 편집기 `file:document-info`, PD-564, PD-1117 | 공식 이름 확인(출처 37). 5탭(`일반·문서 요약[기본]·문서 통계·글꼴 정보·그림 정보`) 모두 실캡처 대조로 구성했다. `일반` 탭은 문서 아이콘·파일 이름·종류·위치·크기·문서 버전·프로그램 버전·만든/수정한/사용한 날짜·속성(읽기 전용·숨김·기록·시스템)·`문서 연결...`, `문서 요약` 탭은 제목·주제·지은이·날짜·키워드·설명 편집·저장(`getDocumentSummary`·`setDocumentSummary`, `title`/`author`/`subject`/`keywords`는 HWP5/HWPX 왕복, `date`/`description`은 세션 유지), `문서 통계` 탭은 9행(`문서 전체`·`현재 선택 영역`), `글꼴 정보` 탭은 언어 콤보·사용된/대체된 글꼴 2단 목록·글꼴 바꾸기 아이콘, `그림 정보` 탭은 `그림 목록` 4열(`이름·종류·쪽 수·경로`)과 `그림 삽입·저장·더 보기` 도구 줄을 표시한다. `설명` 필드의 HWP5 `SummaryInformation` 영속화와 글꼴/그림 일괄 작업·문서 연결 동작이 남아 일부로 둔다 |
| 파일 | 편집 용지 | 편집 용지 | 일부 | 편집기 `file:page-setup`, PD-947 | 공식 이름 확인(출처 37). 대화상자는 참조 창 540×640·페이지/레이아웃 탭·477×489 여백 화면·취소→확인으로 맞췄다. 공통 단일 chevron-down 콤보, 라벨-컨트롤 간격 토큰 8px·10px, 새 단위·스테퍼 양식(값+mm을 입력 박스 왼쪽에 붙여 표시하고 위·아래 쉐브론은 별도 박스·구분선 없이 입력 박스 안 오른쪽 끝에 배치)을 적용했다. 레이아웃 탭의 구역 시작·짝수/홀수·첫 페이지·텍스트 방향·단 개수·테두리…·줄 번호…는 모델이 없어 비활성 표시만 한다. 참조 캡처 1장과 실측 좌표를 근거로 하며 픽셀 동일성은 주장하지 않고 제목 바·색·글꼴은 모달 공통 규격이다 |
| 파일 | PDF로 저장하기 | PDF로 저장하기 | 같음 | PD-396, PD-478 | 글자 검색·복사 가능한 PDF. 공식 이름 확인(출처 37). 같은 파일 메뉴에 `PDF 가져오기…`(엔진 `pdf → hwpx` 변환 뒤 한글 편집기 적재, 10 MiB·`%PDF-` 매직 상한)도 연동했다 |
| 파일 | 최근 작업 문서 | 최근 작업 문서 | 같음 | `apps/hwp-studio/index.html` | 공식 이름 확인(출처 48). `최근 문서`에서 바꿈(PD-440). `최근 문서 목록…` 대화상자 이름은 그대로 |
| 파일 | 끝 | — | 같음 | ui/app.js | 앱 종료는 창 닫기·Ctrl+Q. 공식 이름 `끝`(출처 37) |
| 편집 | 되돌리기 | 되돌리기 | 같음 | 편집기 `edit:undo` | 공식 이름 확인(출처 38) |
| 편집 | 다시 실행 | 다시 실행 | 같음 | 편집기 `edit:redo` | 확인(출처 38) |
| 편집 | 오려 두기 | 오려 두기 | 같음 | 편집기 `edit:cut` | 확인(출처 38) |
| 편집 | 복사하기 | 복사하기 | 같음 | 편집기 `edit:copy` | 확인(출처 38) |
| 편집 | 붙이기 | 붙이기 | 같음 | 편집기 `edit:paste` | 확인(출처 38) |
| 편집 | 모양 복사 | 모양 복사 | 같음 | 편집기 `edit:format-copy` | 확인(출처 38) |
| 편집 | 지우기 | 지우기 | 같음 | 편집기 `edit:delete` | 확인(출처 38) |
| 편집 | 모두 선택 | 모두 선택 | 같음 | 편집기 `edit:select-all` | 확인(출처 38) |
| 편집 | 찾기 | 찾기(F) | 같음 | 편집기 `edit:find` | 접근 키 표기가 붙음. 확인(출처 38) |
| 편집 | 찾아 바꾸기 | 찾아 바꾸기(E) | 같음 | 편집기 `edit:find-replace` | 확인(출처 38) |
| 편집 | 다시 찾기 | 다시 찾기(X) | 같음 | 편집기 `edit:find-again` | 확인(출처 38) |
| 편집 | 찾아가기 | 찾아가기(G) | 같음 | 편집기 `edit:goto` | 확인(출처 38) |
| 편집 | 글자 바꾸기 ▸ 대문자/소문자 바꾸기·전각/반각 바꾸기·일어 바꾸기 | 글자 바꾸기 ▸ 대문자/소문자 바꾸기·전각/반각 바꾸기·일어 바꾸기 | 같음 | 편집기 `edit:change-case`·`edit:change-width`·`edit:change-japanese`, PD-452, PD-563 | 공식 이름과 자리(`편집` 아래 하위 메뉴, 출처 38, 62) 확인. 세 대화상자(대문자/소문자 6가지 방법, 전각/반각 5가지 대상, 히라가나↔가타카나)와 `바꾸기` 단추를 도움말대로 두었다. 블록이 없으면 안내만 한다(공식 쪽과 같다). 블록의 글자 수는 그대로여서 엔진이 글자를 제자리에서 바꾼다(`convertParagraphChars`). 각주·그림 닻·하이퍼링크·누름틀·탭의 자리와 글자 모양이 그대로이고 자동 번호·새 번호의 공백 자리표는 바꾸지 않으며 되돌리기는 한 단계다. 머리말·꼬리말·각주 안은 막는다 |
| 편집 | 글자 바꾸기 ▸ 한자로 바꾸기·한글로 바꾸기·간체/번체 바꾸기 | — | 일부 | 편집기 `edit:change-hanja`·`edit:change-hangul`·`edit:change-simplified-traditional`, `apps/hwp-studio/src/command/{hanja-convert.ts,hanja-data.ts}`, PD-1117 | Unicode 18.0.0 Unihan(`kHangul`, `kSimplifiedVariant`, `kTraditionalVariant`, `kGradeLevel`) 기반 변환표(한자→한글 8525쌍 역색인 후보 목록, 간체↔번체 6840·7291쌍)로 동작한다. 세 대화상자 모두 실캡처 대조를 마쳤다(`한자로 바꾸기` 2단 분류·후보 선택기·5종 `입력 형식`·사전 미리보기·`복사하기`, `한글로 바꾸기` 단일 `바꿀 방법` 아래 `한자를 한글로` 체크박스+들여쓴 `표시 방식` 가로 라디오(`한글`/`漢字(한글)`)+`구결을 한글로` 체크박스, `간체/번체 바꾸기` `간체를 번체로`/`번체를 간체로`). 사용자 한자 등록/사전 파일·구결 변환이 남아 일부다. Unihan 고지는 `THIRD_PARTY_NOTICES.md`에 있다 |
| 보기 | 쪽 윤곽 | 쪽 윤곽 | 일부 | `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `apps/hwp-studio/src/eo-overrides.css`, `apps/hwp-studio/src/upstream/core/user-settings.ts`, PD-1116 | 공식 이름 확인(출처 39, 64). 보기 메뉴의 `view:page-outline` 체크 항목이 `ViewSettings.pageOutline`(기본 꺼짐)을 바꾸고 `:root[data-page-outline="shown"]`일 때 쪽 캔버스·쪽 자리 표시자에 경계선을 그린다. 설정은 사용자 설정에 저장된다. 공식 쪽 윤곽의 세부 표시(옵션·모양)는 쪽 이름만 확인해 더 구현하지 않았다 |
| 보기 | 화면 확대/축소 | 화면 확대/축소 | 같음 | 편집기 `view:zoom-dialog`, PD-396, PD-609 | 확인(출처 39). 대화상자는 참조 창 230×152(내용 230×120)의 `배율(S):` 라벨·89×24 입력 상자(10~400 %, `%` 안장)·옆 20×24 증감 버튼·취소→확인 50×24로 맞췄다 |
| 보기 | 쪽 맞춤·폭 맞춤·100% | 쪽 맞춤·폭 맞춤·100% | 같음 | 편집기 `view:zoom-fit-page` 외 | 배율 50~500% 항목도 있다. 쪽 맞춤·폭 맞춤은 공식 메뉴 목록에 없어 확인하지 못함 |
| 보기 | 조판 부호 | 조판 부호 | 같음 | 편집기 `view:ctrl-mark` | 확인(출처 39) |
| 보기 | 문단 부호 | 문단 부호 | 같음 | 편집기 `view:para-mark` | 확인(출처 39) |
| 보기 | 투명 선 | 투명 선 | 같음 | 편집기 `view:border-transparent` | 확인(출처 39) |
| 보기 | 문서 창 ▸ 가로 눈금자·세로 눈금자 | 문서 창 ▸ 가로 눈금자·세로 눈금자 | 같음 | 편집기 `view:h-ruler`·`view:v-ruler`, PD-447 | 공식 이름과 자리 확인(출처 39). 둘 다 켜진 채 시작하고 따로 끄고 켠다. 표시 여부는 창 설정이라 문서에 저장하지 않는다(HWP·HWPX에 그 필드가 없다) |
| 보기 | 문서 창 ▸ 문서 탭·상황 선·가로/세로 이동 막대·문서 창 모양 설정 | 문서 창 ▸ 문서 탭·상황 선·이동 막대·문서 창 모양 설정 | 일부 | 편집기 `view:doc-tabs`·`view:status-line`·`view:scroll-bars`·`view:doc-window-settings`, `apps/hwp-studio/src/command/missing-bundle.ts`, `apps/hwp-studio/src/eo-overrides.css`, `apps/hwp-studio/src/styles/modal-dialogs.css`, PD-1116 | 같은 `문서 창` 아래 공식 항목이다(출처 39). 문서 탭·상황 선·이동 막대는 `ViewSettings`의 불린 설정(기본 켜짐)으로 켜고 끄며 `:root` 데이터 속성으로 표시를 바꾼다. `view:doc-window-settings`의 `DocWindowSettingsDialog`는 쪽 배치(자동·한 쪽·두 쪽·맞쪽·여러 쪽)·여러 쪽의 쪽 수·쪽 이동 방향·세로 휠을 가로 이동으로 바꾸기를 편집해 사용자 설정에 저장한다. 참조 앱 문서 창 모양 설정의 나머지 옵션과 쪽 윤곽 연동은 넣지 않았다 |
| 보기 | 편집 화면 나누기 ▸ 나누지 않음·가로로 나누기·세로로 나누기·가로 세로 나누기 | 편집 화면 나누기 ▸ 나누지 않음·가로로 나누기·세로로 나누기·가로 세로 나누기 | 같음 | 편집기 `view:split-none`·`view:split-horizontal`·`view:split-vertical`·`view:split-quad`, `apps/hwp-studio/src/embed/split-view.ts`, PD-1137, PD-1138 | 공식 이름·자리·하위 항목 4종·단축키(`Ctrl+W,H`·`Ctrl+W,V`) 및 `[보기]` 드롭다운·도구줄 펼침 4종 아이콘 실캡처 대조 완료(출처 39, 70, 73). 편집 화면을 가로/세로 2분할(경계선 드래그·더블클릭 해제) 또는 4분할로 나누고 각 분할 영역이 독립 스크롤을 유지하며 실시간 공유 버퍼 편집과 공존한다 |
| 보기 | 창 배열 ▸ 가로로 배열·세로로 배열·겹치게 배열·모두 아이콘으로 | 창 배열 ▸ 가로로 배열·세로로 배열·겹치게 배열·모두 아이콘으로 | 같음 | `apps/hwp-studio/index.html`, `crates/consorsoffice-desktop/src/window_commands.rs` (`ArrangeMode::Horizontal`·`Vertical`·`Cascade`, `minimize-all`), `ui/doc-window-actions.js`, PD-1137, PD-1138 | 공식 이름·자리·하위 항목 4종·단축키(`Ctrl+W,M`) 및 `[보기]` 드롭다운·리본 펼침 4종 아이콘·`겹치게 배열`/`모두 아이콘으로` 사이 구분선 실캡처 대조 완료(출처 39, 71, 73). 데스크톱 셸이 열린 모든 문서 창을 가로·세로·겹치게 배열하거나 모두 최소화한다 |
| 보기 | 창 전환 | 창 전환 | 같음 | `apps/hwp-studio/index.html`, `ui/doc-window-actions.js`, `apps/hwp-studio/src/embed/shell-menu.ts`, `crates/consorsoffice-desktop/src/window_commands.rs` (`list_document_windows`·`focus_document_window`), PD-1137, PD-1138 | 공식 `[보기]` 탭 `창` 그룹 및 리본 `창 전환` 펼침·`[보기]` 드롭다운 하단 열린 창 목록 실캡처 대조 완료(출처 39, 72, 73). `[보기]` 드롭다운 하단과 `창 전환` 메뉴에 번호(`1`~`9`) 붙은 열린 창 목록(`:1`/`:2` 포함, 활성 창 표시)을 제공하고 클릭 즉시 전환한다. `[창 목록]` 다중 선택 일괄 저장 대화 상자 자체는 전체 실캡처 미확보로 미확인(QA 제시 제외) 유지 |
| 보기 | 새 창 | 새 창 | 같음 | `apps/hwp-studio/index.html`, `apps/hwp-studio/src/main.ts` (`applySharedBytes`·`getViewState`), `ui/doc-shared-buffer.js`, `ui/hwp-session.js`, `crates/consorsoffice-desktop/src/{windows.rs,window_commands.rs}`, PD-1137 | 공식 `[보기]` 탭 `창` 그룹 실캡처 및 공식 도움말 확인(출처 69). 현재 문서를 실시간 공유 버퍼가 연결된 새 창으로 열어 동시 편집·독립 보기(스크롤·커서·쪽)·교차 창 되돌리기/다시 실행·저장/다른 이름 저장/지문 공유·`:1`/`:2` 제목·동료 창 즉시 닫기·단독 복귀 시 접미사 제거·편집 화면 나누기 공존을 지원하며, 공식 제한과 같이 암호 보호 문서에서는 Fail-Closed로 거부한다 |
| 보기 | 격자 보기·격자 설정 | 격자 보기·격자 설정 | 같음 | 편집기 `view:toggle-grid`, PD-396 | 확인(출처 39) |
| 보기 | 메모 ▸ 메모 보이기/숨기기·메모 안내선 표시·메모 내용 보기 | 같은 이름 | 일부 | 편집기 `view:memo-visibility`·`view:memo-guides`·`view:memo-list`, `apps/hwp-studio/src/memo/memo-controller.ts`, PD-1113 | 보기 메뉴의 메모 하위 항목 문구는 공식 도움말에서 확인하지 못했고(검색 근거 없음) 기존 번들 문자열을 따랐다. 보이기/숨기기는 메모 창·하이라이트·안내선을 함께 숨기고 사용자 설정에 저장하며, 안내선 토글은 선만 숨기고, 메모 내용 보기는 목록에서 편집·위치 이동·삭제를 한다 |
| 보기 | 도구 상자(기본·서식 등) | 기본·서식 | 일부 | 편집기 `view:toolbox-basic`, `ui/context-toolbar-groups.ts`, apps/hwp-studio/index.html, PD-1114 | 이름은 같다(출처 39). 그림을 선택하면 회전·대칭·개체 속성·개체 지우기 그룹(`.tb-rotate-group`)이, 표 개체를 선택하면 표/셀 속성·줄/칸 추가·줄/칸 지우기·표 나누기·표 붙이기·표 지우기·캡션 그룹(`.tb-table-group`)이 기본 도구 상자에 나타난다. 공식 개체 탭의 표 그리기·표 지우개·표마당·스타일·셀 테두리/배경·셀 음영·그림 효과·자르기·크기 고정·사진 편집 등은 엔진·명령이 없어 넣지 않았다. 맥락 탭이 기본 탭을 완전히 대체하지는 않고 그룹으로 덧붙는다 |
| 입력 | 표 | ≠ 표 ▸ 표 만들기 | 같음 | 편집기 `table:create`, PD-613 | 메뉴가 입력이 아니라 표에 있다. 대화상자는 참조 창 242×178(내용 242×146)의 `열 개수(C):`·`행 개수(R):` 입력 66×24와 옆 20×24 증감 버튼·취소→확인 50×24로 맞췄다 |
| 입력 | 차트 | 차트 | 일부 | 앱 `insert:chart`, `apps/hwp-studio/src/command/missing-bundle.ts`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-formats/src/hwp_engine/session.rs`, `apps/hwp-studio/src/core/wasm-bridge.ts`, PD-1116 | 편집기 입력 메뉴의 `insert:chart`가 `ChartInsertDialog`를 열어 제목·종류(세로 막대·가로 막대·꺾은선·원형)·항목·계열 이름·값·mm 단위 크기를 받아 `insertChart` 세션 op로 엔진에 넣는다. 기존 차트는 `listCharts`·`getChartDataByIndex`·`setChartDataByIndex`로 데이터를 읽고 고치며(`insert:chart-data-edit`), 엔진 `EditCommand::InsertChart`와 `insert_chart_json`이 저장 왕복을 맡는다. 계열 1개·기본 종류 4종만 다루고 참조 앱의 차트 모양·축·범례 설정 대화상자는 없다 |
| 입력 | 그림 | 그림 | 같음 | 편집기 `insert:image`, `apps/hwp-studio/src/embed/file-drop.ts`, `scripts/test-hwp-studio.mjs` | 끌어 놓은 그림은 빈 파일·32 MiB 초과·5천만 화소 초과·한 변 65535px 초과를 디코딩 전에 거부하고 유효한 그림만 `insertDroppedImageAtClientPoint`로 넣는다 |
| 입력 | 도형 | 도형 | 같음 | 편집기 `insert:shape` | |
| 입력 | 글상자 | 글상자 | 같음 | 편집기 `insert:textbox` | |
| 입력 | 수식 | 수식 | 같음 | 편집기 `insert:equation` | |
| 입력 | 문자표 | 문자표 | 같음 | 편집기 `insert:symbols`, PD-396 | Ctrl+F10 |
| 입력 | 각주 | 각주 | 같음 | 편집기 `insert:footnote` | |
| 입력 | 미주 | 미주 | 같음 | 편집기 `insert:endnote` | |
| 입력 | 하이퍼링크 | 하이퍼링크 | 같음 | 편집기 `insert:hyperlink` | Ctrl+K,H |
| 입력 | 책갈피 | 책갈피 | 같음 | 편집기 `insert:bookmark` | |
| 입력 | 상호 참조 | 상호 참조 | 일부 | 앱 `insert:cross-reference`, `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-formats/src/hwp_engine/session.rs`, PD-1116 | 공식 이름 확인(출처 63). 편집기 입력 메뉴의 `insert:cross-reference`(Ctrl+K,R)가 `CrossReferenceDialog`를 열어 참조 종류(책갈피·개요 번호·쪽 번호·표·그림·수식·목차)와 대상 이름·표시 문구를 받아 `%xrf`(`CROSS_REF`) 필드를 `insertCrossReference` 세션 op로 넣는다. 대상 이름은 직접 입력받고 문서에서 찾아 보여 주는 대상 목록·하이퍼링크 옵션·캡션 자동 탐색은 없다 |
| 입력 | 메모 ▸ 새 메모 | 새 메모 | 일부 | 편집기 `insert:comment`, `apps/hwp-studio/src/{command/memo.ts,memo/memo-dialog.ts,memo/memo-controller.ts}`, `crates/consorsoffice-formats/src/hwp_engine/{memo.rs,session.rs}`, PD-440, PD-1113 | 공식 이름 확인(출처 47). `주석`에서 바꿈(PD-440). 본문 문단에 메모를 넣고 오른쪽 메모 창 카드·하이라이트·안내선으로 보며 편집·위치 이동·삭제한다. HWPX 저장·재열기에서 작성자·시각·본문·모양·앵커를 보존하고 HWPX 필드·문단 분할 뒤 앵커를 따른다. HWP 5.0 저장은 메모를 보존하지 못하고(본문만 유지), 표 셀·글상자 메모와 답글은 막는다 |
| 입력 | 메모 ▸ 메모 모양 | 메모 모양 | 일부 | 편집기 `insert:memo-shape`, `apps/hwp-studio/src/memo/memo-shape-dialog.ts`, `apps/hwp-studio/src/core/memo-shape.ts`, PD-1113 | 공식 이름만 확인(출처 47). 모양 대화상자의 세부 배치·문구는 공식 실캡처를 확인하지 못해(검색 근거 없음) 공통 모달 키트 규칙과 HWPX `memoPr` 필드(너비·선 종류·선 굵기·선 색·채우기·활성 색)로 구성했다. 선 종류는 실선·파선·점선·일점 쇄선·이점 쇄선 5종이고 HWPX로 왕복한다 |
| 입력 | 필드 입력 | 필드 입력 | 같음 | 편집기 `insert:field` | Ctrl+K,E |
| 입력 | 캡션 넣기 | ≠ 위·왼쪽 위·…·캡션 없음 | 같음 | 편집기 `insert:caption-top` 외 | 위치 8종과 없음 |
| 입력 | 문단 띠 | 문단 띠 | 같음 | 편집기 `insert:para-band` | |
| 입력 | 날짜/시간/파일 이름 ▸ 날짜/시간 문자열 | 날짜/시간 문자열 | 같음 | 편집기 `insert:date-string`, PD-447 | 공식 이름·자리·키(Ctrl+K,D) 확인(출처 53). 오늘 날짜를 일반 글로 넣고 지우고 고칠 수 있다. 현재 형식은 `날짜/시간 형식`에서 고른 것이다 |
| 입력 | 날짜/시간/파일 이름 ▸ 날짜/시간 코드 | 날짜/시간 코드 | 일부 | 편집기 `insert:date-code`, rhwp 로컬 패치 `insertDateField`, PD-447 | 공식 이름·키(Ctrl+K,C) 확인(출처 53). `%dte` 필드로 저장하고 문서를 열 때 글을 다시 쓴다. rhwp 고정 판에는 공식 프로그램이 만든 날짜 코드 표본이 없어 형식 문자열(`yyyy년 M월 d일` 꼴)은 우리 문법이다. 그래서 공식 프로그램이 만든 코드는 갱신하지 않는다. 형식 대화상자 쪽에도 문법이 없다(출처 65). 결정(2026-12-05): 표본 없이 문법을 확정하지 않고 우리 문법을 둔다 |
| 입력 | 날짜/시간/파일 이름 ▸ 날짜/시간 형식 | 날짜/시간 형식 | 같음 | 편집기 `insert:date-format`, PD-447, PD-461, apps/hwp-studio/src/command/date-time-model.ts, PD-642 | 공식 이름·키(Ctrl+K,F)와 대화상자 구성(국가 선택 한국·미국·일본·중국·대만, 기본 형식, 날짜/시간 코드·날짜/시간 문자열 단추) 확인(출처 53). 공식 도움말에는 형식 문자열 문법이 없고 한국 기본 형식 15개 예만 있다(출처 65, 2026-12-05). 한국 기본 형식은 공식 15개를 순서까지 그대로 둔다: `2013년 10월 09일`, `2013년 10월 09일 (토)`, `13년 10월 09일`, `2013. 10. 09.`, `13/10/09`, `13-10-09 오후 4:59`, `13-10-09 4:59 P.M`, `2013年 10月 09日`, `2013年 10月 09日 (六)`, `2013年 10月 09日 (土)`, `13年 10月 09日`, `2013년 10월 09일 토요일`, `2013-10-09`, `16:59`, `오후 4:59`. 일·월은 0을 채우고 시각은 채우지 않는다(`4:59`, `16:59`). `(六)`·`(土)`는 나라와 상관없이 중국·일본 한자 요일이고 `P.M`은 오전에 `A.M`이다(우리 형식 문자열의 새 토큰 `dddZ`·`dddJ`·`P.M`). 이전 한국 목록 8개 형식(`yyyy년 M월 d일` 꼴)은 목록에서 빠졌지만 계속 알아봐서, 그 형식으로 저장한 문서의 날짜 코드는 열 때 갱신된다. 저장해 둔 고름이 옛 형식이면 기본값(`2013년 10월 09일 토요일`)으로 돌아간다. 미국·일본·중국·대만 목록은 공식 쪽에 값이 없어(검색 근거 없음, 찾은 곳: `date(format).htm`) 우리 값을 그대로 둔다. 형식 문자열 문법은 표본이 없어 우리 것이다(`날짜/시간 코드` 행) 한국 기본 형식은 공식 15개를 순서까지 그대로 둔다(출처 65, 2026-12-05): `2013년 10월 09일`, `2013년 10월 09일 (토)`, `13년 10월 09일`, `2013. 미국·일본·중국·대만 목록은 공식 쪽에 값이 없어(검색 근거 없음, 찾은 곳: `date(format).htm`) 우리 값을 둔다. |
| 입력 | 글자 겹치기 | 글자 겹치기 | 같음 | 편집기 `insert:char-overlap`, 엔진 `insertCharOverlap`, `apps/hwp-studio/src/command/overlap-model.ts`, PD-452, PD-459, PD-461, PD-574, PD-641 | 공식 이름·자리(`입력`) 확인(출처 61). 대화상자는 겹쳐 쓸 글자(9자까지), 겹치기 종류(글자끼리 겹치기·원 문자·반전된 원 문자·사각형 문자·반전된 사각형 문자·기타 문자), `모양 안에 글자 겹치기`, 글자 크기 조절, `넣기`다. 글자 크기 조절은 공식 50%~150%(100% 위아래 각 5단계, 출처 61, 2026-12-05)와 같다. 엔진은 크기 단계를 -8~+2까지만 받았고(10% 단위) 이 상한을 rhwp 로컬 패치로 +5까지 풀었다(`insertCharOverlap`의 값 검사와 HWP 5.0 문서를 다시 열 때 그리는 범위 `-8~+5`, PD-461). 범위를 넘는 값(+6, +127, -9)은 거부하고 거부하면 문서가 바뀌지 않는다. 150%로 넣은 겹치기는 HWP·HWPX로 저장해 다시 열어도 같은 값이고 +2보다 크게 그려진다. `기타 문자`의 모양 이름은 공식 도움말 `insert/overtype/overtype.htm` 쪽에 이름 목록이 없어 검색 근거 없음이고, 우리 이름(삼각형·반전된 삼각형·해·마름모·반전된 마름모·둥근 사각형)을 둔다(PD-641). 본문·표 셀·글상자에 넣고 HWP·HWPX로 저장해 다시 연다. 머리말·꼬리말·각주 안은 막는다 기타 문자의 모양 이름은 공식 쪽에 없다(그림 목록, 검색 근거 없음). 결정: 우리 이름을 둔다. |
| 입력 | 날짜/시간/파일 이름 ▸ 파일 이름 넣기 | 파일 이름 넣기 | 같음 | 편집기 `insert:file-name`, rhwp 로컬 패치 `insertFileNameField`, `apps/hwp-studio/src/command/file-name.ts`, `apps/hwp-studio/src/command/date-time-model.ts`, ui/hwp-session.js, PD-452, PD-478, PD-563, PD-641, PD-1117 | 공식 이름과 자리(출처 53, 59) 확인. 대화상자는 형식(파일 이름만·경로 포함), `양식 모드에서 편집 가능`, `넣기`다. `%pat` 필드(command `$F`)로 저장하고 문서를 열 때와 저장·다른 이름으로 저장할 때(`refreshFileNameFields` 훅 및 데스크톱 파일 제자리 재기록) 파일 이름·경로로 즉시 다시 쓴다. 저장하지 않은 문서에서는 창에 보이는 이름을 넣는다. 공식 도움말 `insert/date/date(filename).htm` 쪽에 저장하지 않은 문서의 동작이 없어 검색 근거 없음으로 지금 동작을 둔다(PD-641). 머리말·꼬리말·각주 안은 막는다. 셸은 연 문서와 저장한 문서의 경로만 페이지에 넘긴다(PD-1117, PD-088의 문서화된 예외) |
| 입력 | 날짜/시간/파일 이름 ▸ 파일 이름 넣기 ▸ 경로 포함 | — | 일부 | `apps/hwp-studio/src/command/file-name.ts`, `apps/hwp-studio/src/command/date-time-model.ts`, PD-452, PD-563, PD-641, PD-1117 | 공식 도움말 `insert/date/date(filename).htm`에는 형식 이름 `경로 포함`만 있고 command 표기가 없어 `$P`는 검색 근거 없음인 추정이다. 셸이 연 문서/저장한 문서의 경로를 넘기면 `경로 포함`을 고를 수 있고 그 경로를 `$F` 코드 값으로 넣는다. 다른 프로그램이 만든 경로 값 `$F` 코드는 폴더를 유지한 채 새 이름으로 갱신한다. 경로를 모르는 문서(저장 전·브라우저 미리보기)에서는 비활성 |
| 입력 | 개체 속성·회전·대칭·개체 지우기 | ≠ 개체 속성·오른쪽 90° 회전·왼쪽 90° 회전·좌우 대칭·상하 대칭·개체 지우기 | 같음 | 편집기 `insert:picture-props` 외 | |
| 서식 | 글자 모양 | 글자 모양 | 같음 | 편집기 `format:char-shape` | |
| 서식 | 문단 모양 | 문단 모양 | 같음 | 편집기 `format:para-shape` | |
| 서식 | 문단 번호 모양 | 문단 번호 모양 | 같음 | 편집기 `format:para-num-shape`, `apps/hwp-studio/index.html`, PD-571 | 공식 `Ctrl+K,N` 코드를 메뉴와 명령 검색에 `Ctrl+K,N`으로 표시한다 |
| 서식 | 글머리표 적용/해제 | 글머리표 적용/해제 | 같음 | 편집기 `format:toggle-bullet`, PD-461 | 공식 도움말은 `서식 ▸ 글머리표 적용/해제`(Shift+Ctrl+Delete, 누를 때마다 전환)를 적는다(출처 41, 66). 편집기에 이미 있던 전환 명령(`toggleBullet`: 기본 글머리표 `●` 정의를 만들고 문단에 적용, 다시 누르면 해제)을 `서식` 메뉴에 이 이름과 키로 놓았다. HWP·HWPX로 저장해 다시 열어도 글머리표가 남는다. 공식 도움말은 기본 글머리표의 모양을 적지 않아(검색 근거 없음) 편집기 기본값 `●`를 둔다. 같은 메뉴의 `글머리표 모양`(도구 단추의 모양 팝업)은 공식 `문단 번호 모양` 대화상자의 `글머리표` 탭에 해당하는 우리 항목이라 그대로 둔다 |
| 서식 | 개요 적용/해제 | 개요 적용/해제 | 같음 | 편집기 `format:outline-toggle`(Ctrl+Insert), PD-452, PD-574 | 공식 이름·자리·키(출처 41, 60) 확인. 편집기는 스타일 `개요 1`~`개요 7`로만 개요 문단을 만들어, 실행할 때마다 `개요 1`과 `바탕글`을 오간다(1수준 번호가 보이고 사라진다). 공식 쪽도 실행하면 `개요 1`(번호 `1.`)이 되고 다시 실행하면 이전 스타일(`바탕글`)로 돌아간다고 적어(출처 60, 2026-12-05 다시 확인) 수준을 이어 가지 않는 지금 동작이 맞다. 해제 때 이전 스타일을 기억하지 않고 항상 `바탕글`로 돌린다. 블록·표 셀 여러 개도 되고 되돌리기는 한 단계다 |
| 서식 | 개요 번호 모양 | 개요 번호 모양 | 같음 | 편집기 `format:outline-shape`, apps/hwp-studio/src/command/outline-model.ts, PD-447, PD-569, PD-642 | 공식 이름·키(Ctrl+K,O)와 대화상자 구성(시작 번호 방식, 적용 범위, 모양 목록, 설정) 확인(출처 55). 엔진은 rhwp의 `createNumbering`·`setSectionDef`다. 모양 목록은 공식 쪽에 이름이 없고(그림 목록) 예 하나(`1.`-`1.1`-`1.1.1`-`1.1.1.1`, 우리 목록에 있음)만 적혀 기본 목록 6가지를 우리가 정해 그대로 둔다(검색 근거 없음, 찾은 곳: 공식 도움말 `outline_numbering(paragraph_number).htm`). `scripts/test-hwp-date-sort-outline-parity.mjs`가 6가지 목록을 고정한다. `사용자 정의` 단추와 지우기 아이콘, `설정` 단추로 사용자 정의 모양 대화상자를 연다. 사용자 정의 모양의 수준별 글자 모양·번호 위치·본문과의 배치와 엔진의 번호 정의 삭제·조회는 아래 일부 행에 적는다 |
| 서식 | 개요 번호 사용자 정의 모양 | — | 일부 | apps/hwp-studio/src/command/outline.ts, apps/hwp-studio/src/command/outline-model.ts, apps/hwp-studio/src/upstream/core/user-settings.ts, crates/consorsoffice-app/src/hwp_session.rs, PD-447, PD-569, PD-1114 | 공식 도움말 55의 `사용자 정의` 대화상자를 구현했다: 10수준 번호 서식(10수준은 `^:`, 엔진에는 `^10`), `번호 넣기`(현재·상위 수준), 번호 모양 17종, `새 번호 모양 추가`(이름), 사용자 정의 목록의 `사용자 정의`·`지우기`와 `설정` 확인. 사용자 정의 모양은 사용자 설정(`rhwp-settings`)에 저장하고 `createNumbering`·`setSectionDef`로 적용하며, 10수준 `setOutlineNumberingStyle` 왕복을 네이티브 엔진으로 확인한다. 다만 rhwp 공개 API(`crates/consorsoffice-app/src/hwp_session.rs`)에는 `setOutlineNumberingStyle`만 있고 `getNumberingList`·`setNumbering`·`setNumberingCharShape`·`deleteNumbering`가 없어 번호 정의 삭제·재조회와 수준별 글자 모양·번호 위치·본문과의 배치를 적용하거나 다시 읽을 수 없다. 그 세 항목은 편집기에 넣지 않고 소스 근거로 불가능을 확정한다 |
| 서식 | 스타일 | 스타일 | 같음 | 편집기 `format:style-dialog`, PD-396 | |
| 서식 | 진하게·기울임·밑줄 | 진하게·기울임·밑줄 | 같음 | 편집기 `format:bold` 외, PD-571 | 도구줄의 글자 효과인 `취소선`·`위 첨자`·`아래 첨자`도 서식 메뉴에 두어 네이티브 막대와 맞췄다 |
| 서식 | 글자 크기 크게·작게 | 글자 크기 크게·작게 | 같음 | 편집기 `format:font-size-increase` 외 | |
| 서식 | 왼쪽·가운데·오른쪽·양쪽·배분 정렬 | 같은 이름 | 같음 | 편집기 `format:align-left` 외 | |
| 서식 | 줄 간격 늘림·줄임 | 줄 간격 늘림·줄임 | 같음 | 편집기 `format:line-spacing-increase` 외 | |
| 서식 | 한 수준 증가·감소 | 한 수준 증가·감소 | 같음 | 편집기 `format:level-increase` 외 | |
| 서식 | 개체 속성 | 개체 속성 | 같음 | 편집기 `format:object-properties` | |
| 서식 | 서식 도구 상자의 글자 색·음영 색 | ≠ 글자 색·형광펜 | 같음 | 편집기 `ui/toolbar.ts` (`#btn-text-color`·`#btn-highlight`) | 서식 도구 상자에 글자 색(`#btn-text-color`, `#text-color-picker`)과 음영/형광펜 색 팔레트(`#btn-highlight`, 7×6 팔레트·색 없음·다른 색, `shadeColor` 동기화) 단추가 모두 있다 |
| 쪽 | 편집 용지 | 편집 용지 | 일부 | 편집기 `page:setup`, PD-947 | 위 파일 메뉴와 같은 대화상자다. 새 단위·스테퍼 양식과 라벨 간격 토큰, 레이아웃 탭 조작·캡처 한계는 위 행과 같다 |
| 쪽 | 쪽 테두리/배경 | 쪽 테두리/배경 | 같음 | 편집기 `page:page-border` | |
| 쪽 | 머리말/꼬리말 | 머리말/꼬리말 | 같음 | 편집기 `page:apply-hf-template`, apps/hwp-studio/index.html, crates/consorsoffice-app/src/hwp_session.rs, scripts/test-hwp-page-number.mjs, PD-396 | 양쪽·홀수·짝수 틀 11종과 쪽 번호·총 쪽수·파일 이름 필드, HWP/HWPX 왕복 |
| 쪽 | 쪽 번호 매기기 | 쪽 번호 매기기… | 같음 | 편집기 `page:page-number`, apps/hwp-studio/src/command/page-number.ts, apps/hwp-studio/src/command/page-number-model.ts, scripts/test-hwp-page-number.mjs, scripts/test-page-number-contract.mjs, PD-403, PD-881 | Ctrl+N,P |
| 쪽 | 새 번호로 시작 | 새 번호로 시작 | 같음 | 편집기 `page:new-page-num`, apps/hwp-studio/src/ui/new-number-dialog.ts, scripts/test-page-number-contract.mjs, PD-609, PD-881 | 대화상자는 참조 창 230×202(내용 230×170)의 `번호 종류` 제목·구획선·`쪽 번호` 라디오·`시작 번호:` 라벨·89×24 입력 상자와 옆 20×24 증감 버튼·취소→확인 50×24로 맞췄다 |
| 쪽 | 현재 쪽만 감추기 | 현재 쪽만 감추기 | 같음 | 편집기 `page:hide-current` | |
| 쪽 | 쪽 나누기 | 쪽 나누기 | 같음 | 편집기 `page:break` | |
| 쪽 | 단 나누기 | 단 나누기 | 같음 | 편집기 `page:column-break` | |
| 쪽 | 구역 나누기 | 구역 나누기 | 같음 | 편집기 `page:section-break`, PD-403 | Alt+Shift+Enter |
| 쪽 | 단·다단 설정 | 다단 설정 | 같음 | 편집기 `page:col-settings` | 하나·둘·셋·왼쪽·오른쪽. 공식 도움말 쪽 제목과 실행 경로가 `쪽 ▸ 다단 설정`(단 설정 대화상자: 자주 쓰이는 모양, 단 종류 일반·배분·평행)이라 이름이 같다(출처 46, 67) |
| 쪽 | 다단 설정 나누기 | 다단 설정 나누기 | 같음 | 편집기 `page:column-def-break`·`column-break-model.ts`·`column-settings.ts`, rhwp 로컬 패치 `insertColumnDefBreak`·`getColumnDefAt`·`setColumnDefAt`, PD-461, PD-478, PD-553 | 공식 이름·키(Ctrl+Alt+Enter) 확인(출처 67). 커서 뒤부터 앞단과 독립인 새 단 정의를 시작한다. 새 정의는 쓰던 단 모양을 그대로 이어받고(없으면 한 단), 문단 머리에 다단 나누기 비트(0x02)를 적어 HWP·HWPX로 저장한 뒤 다시 열어도 남는다. `다단 설정`(`page:col-1/2/3/left/right`·`page:col-settings`)이 `getColumnDefAt`·`setColumnDefAt`으로 캐럿이 속한 단 정의만 독립 조회·수정하고 HWP·HWPX 왕복까지 유지한다(PD-478). 이미 나누기나 구역·단 정의가 있는 문단(과 그 앞 문단 끝)에서는 그 문단 뒤에 빈 문단을 끼워 새 정의를 그 빈 문단에 넣고, 표 안, 머리말·꼬리말·각주 안은 막는다 |
| 쪽 | 구역 설정 | 구역 설정 | 일부 | 편집기 `page:section-settings`, PD-947 | 대화상자는 참조 창 414×413·시작 쪽 번호 종류/숫자 칸·기타 체크 4종·적용 범위·취소→확인으로 맞췄다. 13px 글자·시작 번호 네이티브 스피너 제거·구획선 좌표·컨트롤 높이 24px 토큰·단일 chevron-down·tabular-nums와 새 단위·스테퍼 양식(값+pt를 입력 박스 왼쪽에 붙여 표시하고 쉐브론은 입력 박스 안 오른쪽 끝), 라벨 간격 토큰을 적용했다. 개체 시작 번호(그림·표·수식)는 참조 창에 없어 숨긴 호환 입력으로 남겼고 `새 구역` 적용 범위는 비활성이다. 참조 캡처 1장과 실측 좌표 근거이며 픽셀 동일성은 주장하지 않는다 |
| 표 | 표 만들기 | 표 만들기 | 같음 | 편집기 `table:create`, PD-613 | 참조 창 242×178, `열 개수(C):`·`행 개수(R):` 입력과 증감 버튼, 취소→확인 50×24. 참조에 없는 너비·높이·글자처럼 취급 입력은 화면에서 숨기고 칸 안 표 만들기용 글자처럼 취급은 숨긴 호환 입력으로 유지한다 |
| 표 | 표/셀 속성 | 표/셀 속성 | 같음 | 편집기 `table:cell-props` | |
| 표 | 셀 테두리/배경(각 셀마다·하나의 셀처럼) | ≠ 각 셀마다 적용·하나의 셀처럼 적용 | 같음 | 편집기 `table:border-each` | |
| 표 | 줄/칸 추가하기 | 줄/칸 추가하기 | 같음 | 편집기 `table:insert-row-col`, PD-396, PD-613 | Alt+Insert. 대화상자는 참조 창 289×399의 `줄/칸 수:` 입력 69×24와 증감 버튼, 위쪽·아래쪽·왼쪽·오른쪽 52×52 방향 타일, 취소→확인 50×24로 맞췄다 |
| 표 | 줄/칸 지우기 | 줄/칸 지우기 | 같음 | 편집기 `table:delete-row-col`, PD-613 | Alt+Delete. 대화상자는 참조 창 186×214의 `칸 지우기`·`줄 지우기` 40×40 타일과 취소→확인 50×24로 맞췄다 |
| 표 | 셀 합치기·셀 나누기 | 셀 합치기·셀 나누기 | 같음 | 편집기 `table:cell-merge` 외 | |
| 표 | 표 나누기 | 표 나누기 | 같음 | 편집기 `table:split`, PD-447 | 공식 이름·키(Ctrl+N,A) 확인(출처 42). 커서 줄부터 표를 둘로 나누고 첫 줄은 거부한다. 표를 나누면 둘 사이에 빈 문단이 생긴다 |
| 표 | 표 붙이기 | 표 붙이기 | 같음 | 편집기 `table:attach`, PD-447 | 공식 이름·키(Ctrl+N,Z) 확인(출처 42). 다음 표와 이어 붙인다 |
| 표 | 셀 높이를 같게·셀 너비를 같게 | 같은 이름 | 같음 | 편집기 `table:cell-height-equal` 외 | |
| 표 | 블록 계산식·합계·평균·곱 | 같은 이름 | 일부 | 편집기 `table:block-formula` 외, PD-947 | 대화상자는 참조 창 331×268·계산식/함수/쉬운 범위/형식 입력 230px·취소→확인 70×24로 맞췄다. 13px 글자·입력 높이 24px 토큰·참조 문자열(`계산식:`·`함수:`·`쉬운 범위:`·`형식:`·`세 자리마다 쉼표로 자리 구분`)·단일 chevron-down과 라벨 간격 토큰(오른쪽 정렬, 간격 8px)을 맞췄다. 참조 창에 없는 오류 상태 줄이 남고, 참조 캡처 1장과 실측 좌표 근거이며 픽셀 동일성은 주장하지 않는다 |
| 표 | 1,000 단위 구분 쉼표·자릿점 넣기·빼기 | 같은 이름 | 같음 | 편집기 `table:thousand-sep` 외 | |
| 도구 | 정렬 | 정렬 | 같음 | 편집기 `tool:sort`, apps/hwp-studio/src/command/sort-model.ts, rhwp 로컬 패치 `permuteParagraphs`·`permuteCellParagraphs`, PD-447, PD-557, PD-642 | 공식 자리는 `표`가 아니라 `도구 ▸ 정렬`이다(출처 45, 54). 블록의 문단이나 표 한 열의 셀 블록을 정렬 기준(위치·형식) 3개, 필드 구분, 정렬 설정(뒤에서 앞으로, 종성/중성/초성 순)으로 정렬한다. 공식 쪽에는 오름차순·내림차순이 없어 두지 않았다. 형식은 공식 도움말에 문서화된 `글자(가나다)`·`코드`만 둔다. 숫자 형식은 공식 쪽에 이름이 없어(검색 근거 없음, 찾은 곳: 정렬 도움말 쪽 열리지 않음) 넣지 않았다. `test-hwp-batch-pd447.mjs`와 `scripts/test-hwp-date-sort-outline-parity.mjs`가 두 형식의 비교·안정 정렬·필드 구분·HWP/HWPX 왕복과 한 단계 되돌리기, 숫자 형식 거부를 확인한다 |
| 보안 | 문서 암호 설정 | 문서 암호 설정… | 같음 | 편집기 `file:set-password`, PD-396 | |
| 보안 | 문서 암호 변경 및 해제 | 문서 암호 변경 및 해제… | 같음 | 편집기 `file:change-password`, PD-432, PD-461, PD-566, PD-1115 | 공식 도움말은 `문서 암호 변경 및 해제` 한 항목이고 대화상자에서 `암호 변경`(현재 암호, 새 암호, 암호 확인; 새 암호는 5자 이상 44자까지)과 `암호 해제`(현재 암호)를 고르며 단추는 `변경`·`해제`다(출처 43, 68). 같은 대화상자를 만들었다. 변경은 `문서 암호 설정`과 같은 경로로 새 암호를 쥐고(`exportHwpProtected`·`exportHwpxProtected`) 저장 때 새 암호로 쓰며 `보안 수준`(`보통` AES-128 / `높음` AES-256)을 고른다. 이전 암호로는 열리지 않고 암호 없이도 열리지 않는다. 틀린 현재 암호·5자 미만·44자 초과·확인 불일치는 대화상자가 메시지(암호를 되풀이하지 않음)를 보이고 닫지 않는다. 옛 `문서 암호 해제` 메뉴 항목은 이 항목으로 바뀌었고 `file:clear-password` 명령은 해제 동작으로 남는다 |
| 보안 | 문서 암호 변경 및 해제 ▸ 보안 수준 표시 | 보안 수준 보통·높음 | 일부 | 편집기 `file:change-password`, `apps/hwp-studio/src/embed/password-change-dialog.ts`, `apps/hwp-studio/src/embed/save-password.ts`, `apps/hwp-studio/src/core/wasm-bridge.ts`, `apps/hwp-studio/src/embed/rpc-router.ts`, `crates/consorsoffice-formats/src/hwp_engine/{session.rs,mod.rs}`, `crates/consorsoffice-app/src/hwp_session.rs`, PD-1115 | 공식 도움말 68의 대화상자 `보안 종류`는 현재 문서에 설정된 보안 수준을 표시하고 `보안 수준 보통`·`보안 수준 높음`을 고르게 하며, 높음으로 저장한 문서는 한/글 2007 이전 판에서 불러올 수 없다고 적는다. 편집기 변경·해제 대화상자(`password-change-dialog.ts`)에 `보안 수준` 선택(보통·높음)을 두고, 편집기 세션이 연 문서의 암호화 강도(`HwpSecurityLevel`)를 읽어 `getSaveProtection`으로 알리며 `setSavePassword`가 고른 수준을 받는다. HWP 5.0은 보통 AES-128-CBC·높음 AES-256-CBC로, HWPX는 ODF AES-128-CBC·AES-256-CBC로 쓰고 다시 읽을 때 파일 헤더·`EncryptionInfo`·`META-INF/manifest.xml`에서 강도를 판별한다. 공식 문서에 보안 수준과 암호화 알고리즘의 대응이 명시돼 있지 않고 한/글 2007 이전 판 안내 문구는 아직 대화상자에 넣지 않아 `일부`로 둔다 |
| 보안 | 문서 암호 변경 및 해제 ▸ 열 때 입력한 현재 암호 확인 | 현재 암호를 묻지 않고 열 때 입력한 암호로 확인 | 같음 | `crates/consorsoffice-formats/src/hwp_engine/session.rs`, `crates/consorsoffice-app/src/hwp_session.rs`, `apps/hwp-studio/src/embed/save-password.ts`, PD-1115 | 열 때 입력한 암호를 `ZeroizingSecret`으로 편집기 세션 메모리에만 보관하고(파일·로그·설정에 저장하지 않음) 문서를 바꾸거나 해제할 때 현재 암호 확인에 쓴다. 열기에서 이미 확인했으므로 열린 암호 문서는 현재 암호 칸을 다시 묻지 않고, 다른 현재 암호를 보내면 거부하며, 세 셸 저장 경로의 해제 표시 요청은 암호를 다시 묻지 않는다 |
| 보안 | 배포용 문서로 저장 | — | 일부 | PD-1117, `apps/hwp-studio/index.html`, `save-distribution`, `apps/hwp-studio/src/embed/distribution-save-dialog.ts`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-formats/src/hwp_engine/mod.rs`, `apps/hwp-studio/src/main.ts`, `crates/consorsoffice-app/ui/{hwp-session.js,shell-chrome.js,hwp-host.js,native-menu-hwp.js}`, `crates/consorsoffice-desktop/src/native_menu/{layout/hwp.rs,items_hwp.rs}` | `DistributionSaveDialog`(`쓰기 암호`/`암호 확인` 5~44자 검증, `선택 저장`의 `인쇄 제한`/`복사 제한`, 취소→저장)를 거쳐 엔진 `SerializeFormat::Hwp5Distribution`으로 `serialize_document_to_hwp5_distribution`·`serialize_document_to_hwp5_distribution_with_options`가 배포용 HWP5(`/ViewText/Section*`, `HWP5_FLAG_DISTRIBUTION`, `/FileHeader[40..44]` 인쇄·복사 제한 비트)를 쓰고, 세션 op `exportHwpDistribution`과 편집기 `saveAsDistribution`이 저장 전 `verifyBytes` 검증 뒤 배포용 사본으로 저장한다. 배포용 문서는 비밀번호 없이 다시 열리며 `ole2_codec.rs`의 `HWP5_FLAG_DISTRIBUTION` 거부 가드는 `ViewText`를 읽지 못하는 `Hwp5Codec::unpack` 경로에만 남긴다. 쓰기 암호의 편집 해제 시 재검증은 엔진 제한으로 일부다 |
| 보안 | 배포용 문서 편집 | 배포용 문서 편집 | 같음 | 편집기 `file:convert-editable`, PD-432 | |
| 보안 | 개인 정보 보호·문서 보안 설정 | ≠ 개인정보 스캔/마스킹·문서 보안 검사 | 일부 | 편집기 `tool:privacy-protection`, `tool:document-security`, apps/hwp-studio/src/command/security-settings.ts, apps/hwp-studio/src/upstream/core/user-settings.ts, crates/consorsoffice-app/src/hwp_session.rs, PD-1114, ui/index.html | 공식 도움말 43·`menu_security.htm`·`document_security.htm`·`protection(format).htm` 확인. 우리 도구 메뉴에 `개인 정보 보호`와 `문서 보안 설정`을 두고, 셸의 `개인정보 스캔/마스킹`·`문서 보안 검사`와 이름이 다르다. `개인 정보 보호`는 엔진 `scanThreats`로 개인 정보를 찾아 보여 주고 보호 문자(기본 `*`)로 `RedactPii`를 실행한다. `문서 보안 설정`은 `높음`·`낮음(권장하지 않음)`을 사용자 설정에 저장하고 `높음`이면 엔진 `SanitizeDocument`(Deep)로 숨은 글자·스크립트·OLE·메타데이터를 정리한다. 공식의 8종 표시 형식 선택(`전화번호`·`주민등록번호`·`외국인등록번호`·`전자우편`·`계좌번호`·`신용카드 번호`·`IP 주소`·`생년월일`)과 개인 정보 보호 암호(5~44자)·선택 글자 보호·개인 정보 보호 해제는 엔진 API가 없어 넣지 않았다 |
| 검토 | 맞춤법 검사 | — | 범위 밖 | PD-396 | 허용 라이선스 한국어 사전 없음(QA 결정) |
| 검토 | 사전·유의어/반의어 사전 | — | 범위 밖 | PD-396 | 허용 사전 데이터 없음 |
| 검토 | 메모 ▸ 새 메모 | 새 메모 | 일부 | 편집기 `insert:comment`, PD-1113 | 입력 메뉴 행과 같은 명령. 검토 메뉴에도 같은 묶음이 있다(출처 44). HWPX 기준 영속화와 HWP 5.0·표 셀·글상자 한계는 입력 메뉴 행과 같다 |
| 검토 | 변경 내용 추적 | 변경 내용 추적 | 일부 | 앱 `edit:track-changes-toggle`, `edit:track-changes`, `edit:track-accept-all`, `edit:track-reject-all`, `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-formats/src/hwp_engine/session.rs`, PD-1116 | 편집기 검토 메뉴에 `변경 내용 추적` 토글(기본 꺼짐)·`변경 내용 추적 목록…`(`TrackChangesDialog`, `mb-track-items`)·`모두 수락`·`모두 거부`가 있다. 엔진은 `TRACK_INSERT`·`TRACK_DELETE` 필드를 `listTrackChanges`로 읽고 `insertTrackChange`(삽입·삭제, 작성자, 내용)로 기록하며 `resolveTrackChange`·`resolve_track_changes`로 항목별/전체 수락·거부한다. 추적 기록 켬 상태에서의 일반 편집 명령 자동 변환과 원문/마크업 표시 전환은 넣지 않았다 |
| 검토 | 문서 비교 | 문서 비교 | 같음 | 편집기 `edit:compare-documents`, `apps/hwp-studio/src/main.ts`, `crates/consorsoffice-app/ui/shell-chrome.js` | 전체 편집기 명령은 있으나 앱 embed 프로필은 다른 파일을 편집기에 불러오는 문서 교체를 막으려 명령을 숨기고 macOS 네이티브 항목(`tool:hwp-compare`)도 비활성화한다 |
| 검토 | 문서 이력 관리 | 문서 이력 관리 | 같음 | 편집기 `edit:document-history`, `apps/hwp-studio/static/storage-shim.js` | 스냅샷 저장·목록·삭제·현재 문서와 비교. 앱 embed 프로필의 불투명 출처 프레임은 IndexedDB 대신 메모리 저장소로 동작한다 |
| 검토 | 교정 부호 | — | 범위 밖 | | 오픈소스 오피스 공통 기능 아님 |
| 도구 | 환경 설정 | 환경 설정 | 같음 | 편집기 `tool:options` | |
| 도구 | 매크로 | — | 범위 밖 | PD-393 | 매크로 미지원 |
| 도구 | 차례/색인 | — | 없음 | PD-396, `apps/hwp-studio/index.html`, `crates/consorsoffice-app/src/hwp_session.rs`, `crates/consorsoffice-app/ui/doc-toc.js`, `crates/consorsoffice-app/ui/doc-index.js` | 편집기 도구 메뉴(`apps/hwp-studio/index.html`)와 네이티브 한글 도구 메뉴(`crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs`, `crates/consorsoffice-app/ui/native-menu-hwp.js`)에 차례/색인 항목과 명령이 없다. rhwp 공개 API(`crates/consorsoffice-app/src/hwp_session.rs`)에는 차례 필드·색인 표시를 넣거나 차례를 갱신하는 메서드가 없고, 필드 삽입은 `insertClickHereField` 계열·`insertDateField` 계열·`insertFileNameField` 계열과 머리말·꼬리말 표지 `insertFieldInHf`(1~3)뿐이다. 문서 조회는 `getOutlineNavigation()`(개요 문단의 level·number·title·page·section·paragraph), `getStructure(mode)`(개요·조문 트리), `getStyleList()`(기본 스타일 `차례 제목`·`차례 1`~`차례 3`), `getFieldList()`(기존 필드 읽기)까지만 연다. 이 조회와 `insertParagraph`·`insertText`·`applyStyle`로 일반 문단을 나열하면 HWP 차례 필드와 색인 표시가 아니어서 갱신·쪽 번호 연결이 되지 않는다. 문서 모듈의 목차·색인(`crates/consorsoffice-app/ui/doc-toc.js`의 `eo-doc-toc`·`h1`~`h6`, `crates/consorsoffice-app/ui/doc-index.js`의 `XE`·`INDEX` 필드)은 contenteditable DOM 모델과 페이지 층에 기대어 HWP WASM 문서 모델에 쓸 수 없다. 그래서 그림 개체 같은 대체물을 만들지 않고 없는 상태로 둔다 |
| 도구 | 도구 상자·모양(스킨) | 스킨 설정 | 일부 | 편집기 `view:skin-oldschool` 외, `tool:skin-settings`, apps/hwp-studio/src/command/skin-settings.ts, PD-1114 | 공식 도움말의 `도구 ▸ 스킨 설정` 대화상자를 구현했다. `모드 선택`(라이트·다크·시스템 설정)과 `스킨`(클래식·모던·올드스쿨)을 고르면 바로 미리 보고 `설정`으로 적용하며 사용자 설정에 저장한다. 공식의 `색상형` 모드, 색을 조합하는 `사용자 정의 스킨`(추가·고치기·지우기), 도구 상자 `스킨 그림`은 테마 체계에 없어 더미로 넣지 않고 남긴다. 공식 목록 이름과 다르다 |
| 도움말 | 한글 정보 | ≠ 제품 정보 | 같음 | `apps/hwp-studio/index.html` | 공식 문구는 `한/글 정보`(출처 49)이나 일상 UI의 외부 제품 브랜드 문구를 없애기 위해 제품 정보로 둔다(PD-440, PD-545) |
| 도움말 | 도움말 | 도움말 | 일부 | `apps/hwp-studio/index.html`, `apps/hwp-studio/src/command/missing-bundle.ts`, `apps/hwp-studio/src/styles/modal-dialogs.css`, PD-1116 | 편집기 도움말 메뉴의 `help:help`(F1)가 `HelpDialog`(`mb-help-items`)를 열어 편집기 주요 명령 안내를 보여 준다. 외부 도움말 문서를 여는 기능은 없다 |

## 공식 메뉴에 없는 편집기 항목

공식 온라인 도움말의 메뉴 목록에서 찾지 못한 우리 편집기 항목이다. 이 표의 비교 대상이 아니라서 행에서 뺐다(PD-440).

- `보기 ▸ 잘림 보기`: 공식 보기 메뉴에 같은 이름이 없다(출처 39).
- `표 ▸ 행/열 바꿈 복사·붙여넣기`: 공식 표 메뉴에는 `표 붙이기`·`표 뒤집기`가 있고 같은 이름은 없다(출처 42).

## 출처

공식 온라인 도움말을 2026-12-04에 읽었다. 링크 텍스트는 쪽 제목만 적고 주소는 두지 않는다. 번호는 `docs/parity/` 표 전체에서 같다.

- 공식 도움말 37: `[파일] 메뉴` 항목 목록
- 공식 도움말 38: `[편집] 메뉴` 항목 목록
- 공식 도움말 39: `[보기] 메뉴` 항목 목록
- 공식 도움말 40: `[입력] 메뉴` 항목 목록
- 공식 도움말 41: `[서식] 메뉴` 항목 목록
- 공식 도움말 42: `[표] 메뉴` 항목 목록
- 공식 도움말 43: `[보안] 메뉴` 항목 목록
- 공식 도움말 44: `[검토] 메뉴` 항목 목록
- 공식 도움말 45: `[도구] 메뉴` 항목 목록
- 공식 도움말 46: `[쪽] 탭` 설명
- 공식 도움말 47: `입력 ▸ 메모`. `새 메모`, `메모 모양`
- 공식 도움말 48: `파일 ▸ 최근 작업 문서`
- 공식 도움말 49: 도움말 안내와 폴더 정보. `한/글 정보`
- 공식 도움말 53: `입력 ▸ 날짜/시간/파일 이름`(2026-12-04, PD-447). `날짜/시간 문자열`(Ctrl+K,D), `날짜/시간 코드`(Ctrl+K,C), `날짜/시간 형식`(Ctrl+K,F), `파일 이름 넣기`. 형식 대화상자는 국가 선택(한국·미국·일본·중국·대만)과 기본 형식 목록, 두 실행 단추다. 형식 문자열의 문법은 쪽에 없다
- 공식 도움말 54: `도구 ▸ 정렬`(2026-12-04, PD-447). 정렬 기준(위치·형식), 필드 구분, 정렬 설정(뒤에서 앞으로 비교, 종성/중성/초성 순으로 비교), 실행. 블록이 필요하고 문단 단위로 정렬하며 표는 한 열의 두 줄 이상 셀 블록만 된다
- 공식 도움말 55: `서식 ▸ 개요 번호 모양`과 `개요 번호 사용자 정의 모양`(2026-12-04, PD-447). 시작 번호 방식, 적용 범위, 모양 목록(7수준), 사용자 정의·지우기·설정. 설정만으로는 번호가 들어가지 않고 개요 적용(Ctrl+Insert)이 필요하다
- 공식 도움말 59: `입력 ▸ 날짜/시간/파일 이름 ▸ 파일 이름 넣기`(2026-12-05, PD-452, `insert/date/date(filename).htm`). 형식(파일 이름만·경로 포함), `양식 모드에서 편집 가능`, 넣기. 저장하지 않은 문서의 동작과 형식별 command 표기는 쪽에 없다(검색 근거 없음, PD-641)
- 공식 도움말 60: `서식 ▸ 개요 적용/해제`(2026-12-05, PD-452, `format/outline/outline_numbering(attributes_cancel).htm`). Ctrl+Insert. 실행할 때마다 개요 문단과 일반 문단을 오간다
- 공식 도움말 61: `입력 ▸ 글자 겹치기`(2026-12-05, PD-452, `insert/overtype/overtype.htm`). 겹쳐 쓸 글자, 겹치기 종류, 모양 안에 글자 겹치기, 글자 크기 조절, 넣기. `기타 문자`의 모양 이름 목록은 쪽에 없다(검색 근거 없음, PD-641)
- 공식 도움말 62: `편집 ▸ 글자 바꾸기`(2026-12-05, PD-452, `edit/change_characters/change_case.htm`·`change_width.htm`·`change_japanese.htm`). 대문자/소문자, 전각/반각, 일어 바꾸기 대화상자. 블록이 필요하다
- 공식 도움말 63: `입력 ▸ 상호 참조`(2026-12-05, PD-452, `insert/cross_reference/`). 이름만 확인했고 필드 문법 표본은 쪽에 없다
- 공식 도움말 64: `보기 ▸ 쪽 윤곽`(2026-12-05, PD-452, `view/page_outline.htm`). 항목 이름만 확인했다
- 공식 도움말 65: `입력 ▸ 날짜/시간 ▸ 날짜/시간 형식`(2026-12-05, PD-459, `insert/date/date(format).htm`). 국가 선택과 한국 기본 형식 15개 예만 있고 다른 나라 기본 형식 예는 없다. 형식 문자열의 문법 표는 없다. `날짜/시간 코드`(`date(code).htm`)는 코드로 넣은 날짜가 문서를 다시 열 때 현재 시각으로 바뀌고 `편집 ▸ 고치기`로 형식을 바꾼다고만 적는다
- 공식 도움말 66: `서식 ▸ 글머리표 적용/해제`(Shift+Ctrl+Delete)와 `서식 ▸ 문단 번호 모양`(2026-12-05, PD-459, `format/numberbullet/bullet(attributes_cancel).htm`·`numberbullet(main).htm`). 문단 번호·글머리표·그림 글머리표 세 탭
- 공식 도움말 67: `쪽 ▸ 다단 설정`·`다단 설정 나누기`(2026-12-05, PD-459, `format/columns/columns.htm`·`format/break/new_columns.htm`). 단 설정 대화상자(자주 쓰이는 모양, 단 종류 일반·배분·평행), 나누기는 Ctrl+Alt+Enter
- 공식 도움말 68: `파일 ▸ 문서 암호 변경 및 해제`(2026-12-05, PD-459, `file/password/password(change).htm`). `암호 변경`(현재 암호, 새 암호 5자 이상, 암호 확인)과 `암호 해제`, 설정 단추. 자세한 정보의 `보안 종류`는 현재 문서에 설정된 보안 수준을 표시하고 `보안 수준 보통`·`보안 수준 높음`을 고르며, 높음으로 저장한 문서는 한/글 2007 이전 판에서 불러올 수 없다고 적는다
- 공식 도움말 69: `보기 ▸ 새 창`(2026-12-29, PD-1137, `view/new_window.htm`, `[보기]` 탭 `창` 그룹 실캡처 `menu_view.png`·`menu_view_05.png`). 현재 문서를 새 창으로 열어 실시간 동시 편집하며 암호 보호 문서에서는 사용 제한. 창 제목 접미사는 저장소 공통 멀티창 계약(`:1`/`:2`, PD-1130·PD-1135)을 따른다
- 공식 도움말 70: `보기 ▸ 편집 화면 나누기`(2026-12-29, PD-1137, `window/division/division.htm`). `나누지 않음`·`가로로 나누기`(`Ctrl+W,H`)·`세로로 나누기`(`Ctrl+W,V`)·`가로 세로 나누기`
- 공식 도움말 71: `보기 ▸ 창 배열`(2026-12-29, PD-1137, `window/arrange/arrange_windows.htm`). `가로로 배열`·`세로로 배열`·`겹치게 배열`·`모두 아이콘으로`(`Ctrl+W,M`)
- 공식 도움말 72: `보기 ▸ 창 전환`·`창 목록`(2026-12-29, PD-1137, `window/windows_list.htm`·`window/open_list.htm`·`view/toolbar/menu_view.htm`). 열린 문서 창 목록 표시 및 창 전환
- 공개 튜토리얼 실화면 73: `[보기]` 펼침 드롭다운(`편집 화면 나누기`·`창 배열` 서브메뉴 4종 아이콘·`겹치게 배열`/`모두 아이콘으로` 구분선·하단 번호 열린 창 목록 `1..9`) 및 리본 `창 배열`·`창 전환` 펼침 실캡처(2026-12-30, PD-1138). `[창 목록]` 대화 상자 전체 화면 실캡처는 공식 도움말 전 판본 및 공개 튜토리얼 전수 탐색에서도 미확보되어 미확인으로 유지
