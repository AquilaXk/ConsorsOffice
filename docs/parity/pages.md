# Pages(.pages) 창 공식 메뉴 대조표

기준은 참조 앱의 한국어판 Pages(메뉴 ▸ 명령, 도구 막대, 포맷·문서 사이드바)다. 읽는 법과 상태 정의는 [`../office-parity.md`](../office-parity.md)에 있다. 위치의 `ui/`는 `crates/consorsoffice-app/ui/`다. Pages 창은 문서 창을 `.pages` 입출력에 맞춘 것이라 `ui/doc-*.js` 구현을 공유하고, 메뉴 구성은 PD-399가 한국어 사용 설명서에 맞췄다.

공식 문구: 한국어 사용 설명서의 목차와 키보드 단축키 표를 PD-399에서 확인한 이름을 그대로 쓴다. 2026-12-04(PD-440)에 사용 설명서 세 쪽(키보드 단축키, 문서 만들기, 표 행·열)을 다시 읽어 `파일 ▸ 신규`와 표 행·열 항목 6개를 확인했다(출처 50~52). 2026-12-05(PD-453)에 템플릿 저장·섹션·이미지 편집 세 쪽을 더 읽었다(출처 69~71). 설명서가 이름을 싣지 않은 항목은 `미확인`이나 `≠?`로 남겼다. 2026-12-05(PD-459)에 남은 `≠?` 4행을 설명서 쪽 다섯 개(출처 72~76)로 확정해 `≠?`가 없다. 나머지 이름은 같은 한국어판 화면을 기억해 적었고 검색으로 확인하지 못했다. 2026-12-24(PD-645)에 `편집 ▸ 변환` 항목 이름과 포맷 사이드바 `추가` 탭 이름·내용의 공식 한국어 근거를 리포 추적 파일에서 다시 찾았으나 확인하지 못해 현재 표기를 유지했다.

| 탭/그룹 | 공식 명령 | 우리 문구 | 상태 | 근거 | 메모 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| 파일 | 신규 | ≠ 새 문서 | 같음 | ui/index.html | 설명서가 `파일 ▸ 신규`로 적는다(출처 51). 기억한 `새로 만들기`는 틀렸다. 이 항목은 모든 앱 공용 새 문서 메뉴라 이름만 바꾸지 않고 TODO로 남김 |
| 파일 | 열기·최근 사용 항목 열기 | ≠ 열기…·최근 문서 | 같음 | ui/file-open.js | 공식 설명서는 `파일 ▸ 열기`와 `파일 ▸ 최근 사용 열기`(최대 10개)를 적는다(출처 72). 두 메뉴는 다섯 창이 함께 쓰는 공용 메뉴라 Pages 창만 이름을 바꾸지 않는다. 결정: `최근 문서`를 두고 구성 차이로 센다 |
| 파일 | 닫기 | 닫기 | 같음 | ui/index.html | |
| 파일 | 저장 | 저장 | 같음 | ui/index.html | `.pages` 쓰기에 없는 서식은 저장 때 경고(PD-399) |
| 파일 | 복제·이름 변경·다음으로 이동·되돌리기(버전) | — | 범위 밖 | PD-416 | 버전 복원은 클라우드 저장소 이력 |
| 파일 | 내보내기 ▸ PDF·DOCX·텍스트·RTF | ≠ 내보내기 ▸ PDF·DOCX·ODF·RTF·Markdown·TXT | 같음 | ui/export-dialog.js, PD-564 | 공식 목록은 EPUB을 같은 줄에 쓴다(아래 EPUB 행 참고). ODF·Markdown을 더한다 |
| 파일 | 내보내기 ▸ EPUB | — | 범위 밖 | PD-564 | EPUB 없음. 오픈소스 오피스 공통 기능 아님 |
| 파일 | 암호 설정 | — | 없음 | PD-399, PD-416, PD-616, PD-954, docs/format-support.md, crates/consorsoffice-formats/src/pages_engine/mod.rs, crates/consorsoffice-formats/src/pages_engine/write.rs, crates/consorsoffice-app/src/convert_password.rs, crates/consorsoffice-app/ui/office-password.js, crates/consorsoffice-app/ui/index.html, crates/consorsoffice-desktop/src/native_menu/layout/pages.rs | Pages 패키지에는 암호 설정·해제 쓰기 UI와 저장 경로가 없다. 엔진 `pack_pages(doc)`는 Stored ZIP에 평문 IWA와 `Metadata/Properties.plist`만 쓰고 암호 인자를 받지 않는다. 읽기는 PD-954에서 `pgx2` 코어 엔진으로 `.iwpv2` 열기 암호 복호화(PBKDF2 1,000,000회 상한)를 열었으며, 암호 미입력 또는 `.iwph` 등 미지원 암호 패키지는 `EncryptedDocumentUnsupported(DocumentFormat::Pages)`로 Fail-Closed 거부한다. `encrypt_for_format`은 OOXML Agile·PDF AES-256만 다루고, `decode_source_with_password`는 PDF는 `decrypt_pdf`, OOXML·Pages `.iwpv2`는 `decode_rich_full_with_password`로 넘긴다. UI `office-password.js`의 `SUPPORTED_MODULES`에 Pages가 없고 pages 창은 `openEncryptDialog`가 false를 돌려주며, 웹 `index.html`의 `doc-encrypt`는 DOC·SHEET·SLIDE·PDF만, macOS Pages 파일 메뉴에는 `file:doc-encrypt`가 없다. `docs/format-support.md`도 `.iwpv2` 읽기 지원과 쓰기 미지원을 적는다. 암호 설정 쓰기 메뉴는 대체물로 흉내 내지 않고 없는 상태로 둔다(수식 행 제외) |
| 파일 | 페이지 설정 | 페이지 설정 | 같음 | ui/doc-page-setup.js | |
| 파일 | 프린트 | 프린트… | 같음 | ui/office-print.js, ui/doc-page-print.js, PD-399 | |
| 파일 | 프린트 미리 보기 | 프린트 미리 보기 | 같음 | ui/print-preview.js, PD-399 | |
| 파일 | 템플릿으로 별도 저장 | 템플릿으로 별도 저장… | 같음 | ui/pages-templates.js, ui/doc-templates.js, desktop/user_templates.rs, PD-453, PD-478 | 설명서가 `템플릿 선택 화면에 추가`와 `저장`을 적는다(출처 69). 공식 영문 도움말은 템플릿 파일 확장자를 `.template`으로 적는다(출처 76). `저장`은 문서 전체(서식·표·그림)를 공식 `.template` 패키지로 검증 뒤 저장하고, `템플릿 선택 화면에 추가`는 앱 데이터 폴더 로컬 셸 명령(`save_user_template`·`list_user_templates`·`read_user_template`·`delete_user_template`, 64개·10 MiB·100 MiB·안전 파일 이름 상한)에 보관해 `파일 ▸ 템플릿 선택 화면…`의 `나의 템플릿`에서 열고 삭제한다 |
| 편집 | 실행 취소 | 실행 취소 | 같음 | ui/command-history.js | |
| 편집 | 실행 복귀 | 실행 복귀 | 같음 | PD-399 | |
| 편집 | 오려두기 | 오려두기 | 같음 | PD-399 | |
| 편집 | 복사·붙여넣기 | 복사·붙여넣기 | 같음 | ui/doc-paste.js | |
| 편집 | 붙여넣기 및 스타일 일치 | 붙여넣기 및 스타일 일치 | 같음 | ui/doc-paste.js, ui/pages-commands.js, native_menu/layout/pages.rs, PD-481 | 웹 `편집` 메뉴·macOS 네이티브 `편집` 메뉴(`⌥⇧⌘V`)·명령 팔레트에 연결해 문서 창의 `텍스트만 유지` 경로를 실행한다 |
| 편집 | 삭제·모두 선택 | 삭제·모두 선택 | 같음 | ui/doc-paste.js, ui/index.html, native_menu/layout/pages.rs, PD-481 | 웹·macOS 네이티브 `편집` 메뉴에 `삭제`(1단계 실행 취소·읽기 전용 차단)와 `모두 선택`(`Ctrl+A`·`⌘A`)을 연결했다 |
| 편집 | 찾기 ▸ 찾기 | 찾기 | 같음 | ui/find-doc.js | |
| 편집 | 찾기 ▸ 찾기 및 대치 | 찾기 및 대치 | 같음 | ui/ribbon-catalog.js, ui/app-palette.js, native_menu/items_pages.rs, PD-399, PD-571 | 공식 키 `⌥⌘F`(Ctrl+Alt+F)를 웹·명령 검색·네이티브 메뉴·단축키에 연결했다 |
| 편집 | 맞춤법 | — | 범위 밖 | PD-396 | 허용 라이선스 한국어 사전 없음(QA 결정) |
| 편집 | 변환 ▸ 대문자로·소문자로·첫 글자를 대문자로 | ≠? 대문자로·소문자로·첫 글자를 대문자로 | 같음 | ui/doc-text-case.js, ui/index.html, native_menu/layout/pages.rs, PD-405, PD-645 | 웹·네이티브 `편집 ▸ 변환` 3개 항목이 모두 구현·연결돼 있다. 한국어 설명서가 항목 이름을 싣지 않아 문구 대조만 `≠?`다. 2026-12-24(PD-645)에 리포 추적 파일(docs·config·fixtures·crates·scripts)만 다시 확인해 공식 한국어 근거를 찾지 못해 현재 표기를 유지했다(근거 없음) |
| 편집 | 변경 내용 추적 | — | 같음 | ui/doc-notes-ui.js | 도구 메뉴의 변경 내용 추적·모두 수락·모두 거부 |
| 삽입 | 페이지 나누기 | 페이지 나누기 | 같음 | ui/doc-pages.js, PD-399 | ⌘Return |
| 삽입 | 섹션 나누기 | 섹션 나누기 | 같음 | ui/doc-word-layout.js, PD-453 | 공식 이름 확인(출처 70). 새 섹션은 삽입점 다음 새 페이지 상단에서 시작한다고 설명서가 적어(`모든 섹션이 새로운 페이지 상단에서 시작`) 지금 동작이 맞다(2026-12-05 확인). 문서 창의 구역 나누기(다음 페이지)를 `페이지 나누기` 바로 뒤에 둔다. `.pages` 저장 때 경고 |
| 삽입 | 페이지 번호 | 페이지 번호 | 같음 | ui/doc-page-frame.js, ui/doc-page-print.js, ui/pages-thumbs.js, ui/pages-toc-sidebar.js, ui/save-payload-doc-meta.js, scripts/test-page-number-contract.mjs, PD-399, PD-881 | |
| 삽입 | 페이지 수 | 페이지 수 | 같음 | ui/doc-page-frame.js, PD-399 | |
| 삽입 | 날짜 및 시간 | 날짜 및 시간… | 같음 | ui/doc-word-fields.js, PD-399 | |
| 삽입 | 수식 | — | 없음 | PD-399 | QA 지시로 하지 않음 |
| 삽입 | 링크 | 링크 | 같음 | ui/doc-link.js | |
| 삽입 | 북마크 | 북마크… | 같음 | ui/doc-word-fields.js, native_menu/layout/pages.rs, native_menu/items_pages.rs, ui/index.html, ui/ribbon-catalog.js, scripts/test-pages-native-bar-pd646.mjs, PD-399, PD-646 | ⌥⌘B. 네이티브 막대 순서·가속기와 웹 바인딩을 소스 계약 시험으로 고정했고 macOS 실기기 화면은 미확인 |
| 삽입 | 각주·미주 | 각주·미주 | 같음 | ui/doc-notes-ui.js | |
| 삽입 | 목차 | ≠ 목차 ▸ 문서·섹션·다음 항목으로 이동 (목차 업데이트 병행) | 같음 | ui/doc-toc.js, ui/pages-toc-sidebar.js, native_menu/layout/pages.rs, PD-478, PD-492 | 공식 설명서의 `삽입 ▸ 목차 ▸ 문서·섹션·다음 항목으로 이동`, 왼쪽 사이드바 `목차` 탭(`편집`·`목차 삽입`), 포맷 사이드바 `목차` 탭(범위·제목 수준·페이지 번호)과 `목차 업데이트`를 제공한다(출처 73). 중복 `보기 ▸ 문서 개요…`·`삽입 ▸ 자동 목차 생성`은 Pages 메뉴에서 제거했다 |
| 삽입 | 머리말·꼬리말 | 머리말·꼬리말 | 같음 | ui/doc-page-frame.js, ui/pages-commands.js, ui/pages-inspector-extras.js, scripts/test-webui-doc-header-footer.mjs, PD-399 | 머리말·꼬리말 편집 줄과 문서 사이드바 토글, 쪽 번호·페이지 수 필드, 첫 페이지·홀짝 구분 |
| 삽입 | 표 | 표 삽입 | 같음 | ui/doc-table-grid.js, PD-399 | 공식 설명서는 도구 막대의 `표 삽입` 단추에서 `표`를 고른다고 적는다(출처 74). 단추 이름이 같다 |
| 삽입 | 차트 | 차트 | 같음 | ui/doc-dialogs-ext.js | |
| 삽입 | 도형 | 도형 | 같음 | ui/doc-dialogs-ext.js | |
| 삽입 | 텍스트 상자 | 텍스트 상자 | 같음 | ui/doc-text-box-format.js, ui/doc-word-commands.js, PD-471 | 공식 이름 확인(출처 97). 문서 창 텍스트 상자 모델과 메뉴·네이티브 메뉴를 Pages 창에도 연결했다(`.pages` 저장 시 손실 안내) |
| 삽입 | 이미지 | 이미지 | 같음 | ui/doc-image.js, PD-399 | |
| 삽입 | 비디오·오디오·웹 페이지 | — | 범위 밖 | | 오픈소스 오피스 공통 기능 아님 |
| 삽입 | 주석(메모) | 주석 추가 | 같음 | ui/doc-notes.js, PD-399 | `⇧⌘K`는 코파일럿 키와 겹쳐 묶지 않음 |
| 포맷 ▸ 글꼴 | 볼드체·이탤릭체·밑줄체 | 같은 이름 | 같음 | PD-399 | |
| 포맷 ▸ 글꼴 | 취소선 | 취소선 | 같음 | ui/doc-runs-ui.js | |
| 포맷 ▸ 글꼴 | 서체 윈도우 | 서체 윈도우 | 같음 | ui/doc-font-dialog.js, native_menu/layout/pages.rs, native_menu/items_pages.rs, ui/index.html, ui/ribbon-catalog.js, scripts/test-pages-native-bar-pd646.mjs, PD-399, PD-646 | ⌘T. 네이티브 막대 순서·가속기와 웹 바인딩을 소스 계약 시험으로 고정했고 macOS 실기기 화면은 미확인 |
| 포맷 ▸ 글꼴 | 하이라이트 | 하이라이트 | 같음 | ui/pages-commands.js, native_menu/layout/pages.rs, native_menu/items_pages.rs, ui/index.html, ui/ribbon-catalog.js, scripts/test-pages-native-bar-pd646.mjs, PD-399, PD-646 | ⇧⌘H. 네이티브 막대 순서·가속기와 웹 바인딩을 소스 계약 시험으로 고정했고 macOS 실기기 화면은 미확인 |
| 포맷 ▸ 글꼴 | 대문자 ▸ 없음·모두 대문자·작은 대문자·첫 글자만 대문자 | 같은 이름 | 같음 | ui/pages-commands.js | `.pages` 저장 때 경고 |
| 포맷 ▸ 글꼴 | 텍스트 색상·서체 크기 | 텍스트 색상·서체 크기 | 같음 | ui/pages-ui.js | |
| 포맷 ▸ 글꼴 | 기준선(위 첨자·아래 첨자) | 위 첨자·아래 첨자 | 같음 | ui/doc-runs-ui.js | |
| 포맷 ▸ 글꼴 | 윤곽·그림자 | 윤곽·그림자(포맷 사이드바) | 같음 | ui/pages-ui.js, ui/doc-text-fx.js | 사이드바 텍스트 탭. QA 지시로 메뉴 항목은 두지 않음 |
| 포맷 ▸ 텍스트 | 정렬(좌우 정렬 등) | ≠ 좌우 정렬·왼쪽·가운데·오른쪽 맞춤 | 같음 | ui/doc-runs-ui.js, PD-399 | |
| 포맷 ▸ 텍스트 | 간격(줄 간격·단락 앞뒤 간격) | 줄 간격·단락 앞·뒤 간격 | 같음 | ui/doc-line-spacing.js | `.pages` 길이 모드는 모드 2 `amount=16`(pt)만 실표본으로 확인했고 모드 1·4는 미확인(`PD-366`, `PD-649`) |
| 포맷 ▸ 텍스트 | 글머리 기호 및 목록 | 글머리 기호·번호 매기기·체크리스트 | 같음 | ui/doc-runs.js, ui/pages-ui.js, PD-492 | 포맷 사이드바 `구분점 및 목록`에 `없음`·`텍스트 구분점`·`숫자`·`체크리스트`를 제공한다 |
| 포맷 ▸ 텍스트 | 들여쓰기 단계 증가·감소 | 같은 이름 | 같음 | ui/doc-runs-ui.js | |
| 포맷 ▸ 텍스트 | 탭 | 탭… | 같음 | ui/pages-inspector-extras.js, ui/index.html, native_menu/layout/pages.rs, PD-488 | 웹·macOS 네이티브 `포맷 ▸ 탭…` 메뉴와 포맷 사이드바 `레이아웃 ▸ 탭`에서 탭 중단 지점 위치·맞춤(왼쪽·가운데·오른쪽·소수점)·채움선·모두 지우기를 편집한다 |
| 포맷 ▸ 텍스트 | 열 | 열(포맷 사이드바) | 같음 | ui/doc-word-columns.js | |
| 포맷 ▸ 텍스트 | 문단 스타일 | ≠ 단락 스타일·스타일 관리… | 같음 | ui/doc-styles.js, ui/pages-toc-sidebar.js, PD-484, PD-492 | 포맷 사이드바 `단락 스타일` 목록에 기본 스타일과 사용자 지정 스타일을 함께 표시하고 `스타일 관리…`로 바로 연다(공식 `단락 스타일` 기준 확정) |
| 포맷 ▸ 표 | 위에 행 추가·아래에 행 추가·앞에 열 추가·뒤에 열 추가·행 삭제·열 삭제 | 같은 6개 | 같음 | ui/doc-table.js, PD-399 | 설명서의 표 행·열 쪽에서 6개 이름이 모두 같음을 확인(출처 52) |
| 포맷 ▸ 표 | 셀 병합·병합 해제 | 셀 병합·셀 병합 해제 | 같음 | ui/doc-table.js | |
| 포맷 ▸ 표 | 열 너비를 같게·테두리·셀 속성 | ≠ 같은 너비로 열 조절·테두리 및 채우기·표 옵션 | 같음 | ui/doc-table-style.js, ui/pages-ui.js, native_menu/items_pages.rs, ui/index.html, ui/app-palette.js, PD-496, PD-571 | 웹·macOS 네이티브 메뉴, 명령 검색, 완료 안내와 테두리 대화상자 탭(`테두리`·`채우기`)이 Pages 공식 용어를 쓴다 |
| 포맷 ▸ 표 | 정렬·수식(합계) | ≠ 오름차순·내림차순 정렬·합계 | 같음 | ui/doc-table-tab.js, ui/doc-table.js, native_menu/items_pages.rs, PD-490 | 웹과 macOS 네이티브 메뉴에서 한글 용어 누출(`블록 합계`)을 `합계`로 치환했다 |
| 포맷 ▸ 이미지 | 마스크 편집 | 마스크 편집 | 같음 | ui/doc-word-image.js, PD-453 | 공식 이름 확인(출처 75): 구판 한국어 도움말이 `포맷 속성의 이미지 패널에서 마스크 편집`을 적는다. 15.x 설명서는 이미지를 두 번 눌러 나오는 마스크 제어기와 `완료`를 적는다(출처 71). 마스크는 사각 자르기 값(범위 검사)이고 `.pages` 저장 때 `그림 배치` 경고가 난다 |
| 포맷 ▸ 이미지 | 재설정(마스크 제어기)·이미지 재설정 | ≠ 마스크 해제 | 같음 | ui/doc-word-image.js, PD-453 | 공식 쪽에 `마스크 해제`가 없다. 마스크 제어기의 `재설정`과 이미지 조절 윈도우의 `이미지 재설정`이 원래대로 돌린다(출처 71, 75). 결정: 우리 `마스크 해제`를 `재설정` 별칭으로 두고 구성 차이로 센다 |
| 정렬 탭 ▸ 크기 | 원본 크기 | 원본 크기 | 같음 | ui/doc-word-image.js, ui/doc-image.js, ui/doc-word-model.js, native_menu/layout/pages.rs, PD-453, PD-644 | 공식 설명서는 이 단추를 싣지 않는다. 커뮤니티 글 한 곳이 정렬 탭 크기 영역의 `Original Size` 단추를 적는다(근거 1곳, 출처 75). 공식 한국어 도움말에 이름이 없어 현재 표기 `원본 크기`를 유지하고 근거 없음으로 둔다. 마스크가 있을 때의 동작은 어디에도 없다(검색 근거 없음, 찾은 곳: 설명서 15.4·구판 5.2). 결정: 가린 비율을 유지한다. 원본 크기는 파일 픽셀 크기이고 1~500mm를 벗어나면 적용하지 않으며, 마스크가 있으면 자르기 비율을 그대로 두고 `원본 크기 (마스크 비율 유지)`를 알린다. 소스 계약 시험 `test-pages-mask-original-size-parity.mjs`로 고정한다 |
| 포맷 ▸ 이미지 | 도형으로 마스크·선택 항목으로 마스크 | 도형으로 마스크…·선택 항목으로 마스크 | 같음 | ui/doc-object-layer.js, rich_doc_design.rs, PD-471, PD-566 | 공식 이름 확인(출처 71). 7종 도형(타원·둥근 사각형·삼각형·마름모·오각별·육각형·직각삼각형) `clip-path` 마스크와 선택 도형 기반 마스크, DOCX `a:prstGeom` 왕복을 지원한다(`.pages`·ODT·HWPX·PDF 저장 시 손실 안내). 자유 곡선·사용자 지정 도형 마스크는 아래 없음 행 |
| 포맷 ▸ 이미지 | 도형으로 마스크·선택 항목으로 마스크 ▸ 자유 곡선·사용자 지정 도형 마스크 | — | 없음 | ui/doc-object-layer.js, rich_doc_design.rs, PD-471, PD-566 | 마스크 도형은 7종 기본 도형과 선택한 도형에서만 고르고 자유 곡선·사용자 지정 도형 마스크는 없다 |
| 포맷 ▸ 이미지 | 텍스트 줄 바꿈·자르기 | 정렬 메뉴로 이동 | 같음 | ui/doc-word-image.js, PD-399 | |
| 포맷 | 스타일 관리·스타일 만들기 | 스타일 관리…(포맷 사이드바) | 같음 | ui/doc-styles.js, ui/doc-word-commands.js, ui/pages-toc-sidebar.js, PD-484 | Pages 포맷 사이드바 `단락 스타일` 아래 `스타일 관리…`와 명령 검색(`format-styles`)에서 새 스타일 만들기·수정·삭제·적용을 지원한다 |
| 정렬 | 텍스트 줄 바꿈(줄 안·정사각형·위/아래·텍스트 뒤·텍스트 앞) | 같은 이름 | 같음 | ui/doc-word-image.js, PD-399 | |
| 정렬 | 자르기·회전 | ≠ 자르기·오른쪽으로 90° 회전·왼쪽으로 90° 회전·좌우 대칭·상하 대칭·회전… | 같음 | ui/doc-word-image.js, native_menu/layout/pages.rs, PD-490 | 웹과 macOS 네이티브 `정렬` 메뉴의 회전·대칭 항목을 동기화했다 |
| 정렬 | 맨 앞으로 가져오기·맨 뒤로 보내기·그룹화·잠금·배분 | 맨 앞으로 가져오기·맨 뒤로 보내기·앞으로 가져오기·뒤로 보내기·맞춤·배분·그룹화·잠금·선택 창… | 같음 | ui/doc-object-layer.js, rich_doc_design.rs, native_menu/layout/pages.rs, PD-471, PD-490 | 공식 이름 확인(출처 97). 문서·Pages 공통 개체 층으로 순서 4종·6방향 맞춤(웹·macOS 네이티브 상하 맞춤 3종 연결)·가로/세로 배분·그룹화/해제/다시 그룹·잠금/잠금 해제·선택 창을 제공한다(`.pages` 저장 시 손실 안내) |
| 정렬 | 워터마크 | 워터마크… | 같음 | ui/doc-word-layout.js, PD-399 | 기준 앱에서도 배경 대상체라 이 메뉴에 둠 |
| 보기 | 페이지 썸네일 | 페이지 썸네일 | 같음 | ui/pages-thumbs.js, ui/pages-toc-sidebar.js, ui/doc-page-overlays.js, pages_engine/read.rs, PD-453, PD-478 | 공식 이름 확인(출처 70). 왼쪽 열에 쪽마다 인쇄 미리 보기의 쪽 렌더를 줄여 그리고(쪽 번호·구역별 배경색 포함) 누르면 그 쪽으로 간다(최대 500쪽). 썸네일 끌어 옮기기 및 `Alt+↑/↓`로 쪽 순서를 한 단계 실행 취소로 바꾸며 여러 쪽에 걸친 블록은 거부한다. 문서 사이드바 구역 탭의 `섹션 배경`으로 구역별 배경색을 지정·지우기하고 ODT 다중 마스터 페이지로 왕복하며, `.pages` 구역 배경색(`TP.SectionArchive` `f30`/구형 `f28`, Display P3 포함)은 `pgx2 2.1.0`으로 읽어 `page_color`에 반영한다 |
| 보기 | 목차 보기 | 목차 보기 | 같음 | ui/pages-toc-sidebar.js, ui/pages-thumbs.js, PD-478 | 공식 설명서(출처 73)의 왼쪽 사이드바 `목차` 탭(`보기 ▸ 목차 보기`, 제목 클릭 이동·`편집` 수준 선택·`목차 삽입`)과 포맷 사이드바 `목차` 탭을 구현했다 |
| 보기 | 눈금자 보기 | 눈금자 보기 | 같음 | ui/index.html, ui/ribbon-catalog.js, ui/pages-commands.js, ui/ribbon-tabs.js, native_menu/items_pages.rs, PD-571 | 가로·세로 눈금자를 함께 켜고 끈다(기본 숨김). 보기 메뉴·명령 검색·상태 표시줄·`⌘R`(Ctrl+R, 데스크톱 앱만)이 같은 상태를 쓴다 |
| 보기 | 레이아웃 보기 | 레이아웃 보기 | 같음 | ui/doc-object-layer.js, ui/content.css, PD-471 | 공식 이름 확인(출처 97). 본문·머리글·바닥글·표·개체 경계선 안내(`pages-layout-view`)를 토글한다 |
| 보기 | 보이지 않는 요소 보기 | 보이지 않는 요소 보기 | 같음 | ui/doc-status-text.js, native_menu/layout/pages.rs, native_menu/items_pages.rs, ui/index.html, ui/ribbon-catalog.js, scripts/test-pages-native-bar-pd646.mjs, PD-399, PD-646 | ⇧⌘I. 네이티브 막대 순서·가속기와 웹 바인딩을 소스 계약 시험으로 고정했고 macOS 실기기 화면은 미확인 |
| 보기 | 단어 수 보기 | 단어 수 보기 | 같음 | ui/doc-word-count.js, native_menu/layout/pages.rs, native_menu/items_pages.rs, ui/index.html, ui/ribbon-catalog.js, scripts/test-pages-native-bar-pd646.mjs, PD-399, PD-646 | ⇧⌘W. 네이티브 막대 순서·가속기와 웹 바인딩을 소스 계약 시험으로 고정했고 macOS 실기기 화면은 미확인 |
| 보기 | 확대/축소 | ≠ 확대·축소·한 페이지·페이지 맞추기·페이지 너비에 맞추기·100% | 같음 | ui/zoom-range.js, ui/pages-ui.js, native_menu/layout/pages.rs, PD-490 | 한글 용어 누출(`쪽 맞춤·폭 맞춤`)을 Pages 공식 용어(`페이지 맞추기·페이지 너비에 맞추기`)로 웹과 macOS 네이티브 메뉴에서 모두 치환했다 |
| 보기 | 도구 막대 사용자화 | ≠ 도구 상자 라벨 표시 | 범위 밖 | PD-399, PD-562 | 공식 설명서에 대조할 도구 막대 사용자화 화면이 없고, Pages 도구 막대는 고정 구성으로 둔다 |
| 보기 | 포맷 속성 | 포맷 속성 | 같음 | ui/pages-ui.js | 포맷 사이드바 열기 |
| 보기 ▸ 창 | 새 창·모두 정렬·나누기·나란히 보기·동시 스크롤·창 위치 다시 정렬·창 전환 | 새 창·모두 정렬·나누기·나란히 보기·동시 스크롤·창 위치 다시 정렬·창 전환 | 같음 | ui/pages-commands.js, ui/doc-shared-buffer.js, ui/doc-window-actions.js, ui/doc-window-split.js, ui/window-bridge.js, native_menu/layout/pages.rs, desktop/windows.rs, PD-1097, PD-1140 | 원본 Pages 앱에는 동일 문서 새 창 메뉴가 없으나 워드 기준 UI/UX 원칙(PD-1097)과 공통 멀티창 규약(PD-1130~PD-1140)에 맞춰 `보기` 리본 `창` 그룹 7종·웹 메뉴·macOS 네이티브 메뉴·`WindowKind::Pages` 실시간 공유 버퍼(`:1`/`:2` 제목·교차 실행 취소/다시 실행·저장/지문 공유·동료 창 즉시 닫기·단독 복귀·`나누기` 공존)를 제공한다 |
| 공유 | 공동 작업·공유 | — | 범위 밖 | PD-393 | 클라우드 공동 편집 |
| 윈도우 | 윈도우 메뉴(최소화·확대·모두 앞으로) | 최소화·확대·모두 앞으로 가져오기·닫기 | 같음 | crates/consorsoffice-desktop/src/native_menu/layout.rs, native_menu.rs, PD-481 | macOS 네이티브 `윈도우` 메뉴에 `최소화`·`확대`(활성 창 최대화 전환)·`모두 앞으로 가져오기`(모든 창 복원·표시·활성 창 최상단 유지)·`닫기`를 구현했다 |
| 사이드바 ▸ 포맷 | 텍스트 탭(스타일·레이아웃) | 포맷 속성 | 같음 | ui/pages-ui.js, ui/pages-inspector-extras.js, ui/pages-object-tabs.js, ui/doc-context-menu.js, PD-399, PD-492, PD-571 | 선택 개체별 맥락 단일 `tablist`(일반 텍스트 3탭·`.eo-doc-toc` 목차 진입 시 4탭·이미지/차트 2탭·도형/표 3탭), `cm` 단위 통일, 여백 폴백 `2.0cm`, 기본 글꼴 크기 `11.0pt`, `섹션 1` 표기를 적용했다. 문맥 메뉴와 이미지 크기 대화상자도 `서체 윈도우…`·`이미지 조절…`·`이미지`를 쓴다 |
| 도움말 | Pages 도움말 | — | 없음 | ui/index.html, PD-569 | `제품 정보…` 대화상자는 있으나 앱 정보만 보여 주고 Pages 도움말 창은 없다 |
| 사이드바 ▸ 포맷 | 텍스트 탭 ▸ 더 보기 | ≠? 추가 | 같음 | ui/pages-ui.js, ui/pages-toc-sidebar.js, ui/index.html, rich_writers.rs, rich_read_ooxml.rs, rich_read_odt.rs, PD-399, PD-484, PD-488, PD-645 | `#pages-pane-more`에 대문자·합자·기준선 이동·첫 글자 확대·윤곽선 및 그림자·페이지 나누기(새 페이지 시작·다음 단락 유지·줄 유지·첫/마지막 줄 분리 방지, `keepNext`·`keepLines`·`widowControl` DOCX/ODT 직렬화 왕복)·단락 테두리 및 규칙(`단락 테두리 및 규칙…`)을 모두 제공한다. 탭 이름(`추가` vs `더 보기`)은 설명서 미확인(`≠?`)이고, 2026-12-24(PD-645)에 리포 추적 파일만 다시 확인해 공식 한국어 근거를 찾지 못해 현재 `추가`를 유지했다(근거 없음) |
| 사이드바 ▸ 포맷 | 이미지·도형·표·차트 탭 | 이미지·도형·표·차트 | 같음 | ui/pages-object-tabs.js, ui/pages-ui.js, ui/index.html, PD-488, PD-496 | 포맷 사이드바에 개체별 `이미지`·`도형`·`표`·`차트` 탭을 두고 해당 개체 선택 시 자동 전환·속성 실시간 편집(이미지 줄 바꿈/마스크/회전/대칭/자르기/대체 텍스트, 도형·텍스트 상자 채우기/테두리/두께/크기/정렬·도형 스타일, 표 행·열/병합/테두리 및 채우기/표 옵션/정렬/합계, 차트 종류/제목/범례/재편집)을 제공한다 |
| 사이드바 ▸ 문서 | 문서 ▸ 용지·여백·머리글·꼬리말·방향 | 문서 | 같음 | ui/pages-ui.js, PD-431 | |
| 도구 막대 | 보기·확대/축소·삽입·포맷·문서 단추 | 보기·확대/축소·삽입·포맷·문서 | 같음 | ui/pages-ui.js, ui/index.html, PD-557 | 도구줄에 다섯 단추를 이 순서로 두고, `보기`·`확대/축소`·`삽입`은 페이지 창의 기존 명령으로 팝업 메뉴를 연다. `포맷`·`문서`는 사이드바를 전환한다 |

## 출처

한국어 사용 설명서를 2026-12-04에 읽었다. 링크 텍스트는 쪽 제목만 적고 주소는 두지 않는다. 번호는 `docs/parity/` 표 전체에서 같다.

- 공식 설명서 50: 키보드 단축키. `기존 문서 열기(문서 관리자 열기)`, `눈금자 보기 또는 가리기`
- 공식 설명서 51: 문서 만들기. `파일 ▸ 신규`, `파일 ▸ 저장`
- 공식 설명서 52: 표 행·열 추가·제거. `위에 행 추가`, `아래에 행 추가`, `앞에 열 추가`, `뒤에 열 추가`, `행 삭제`, `열 삭제`
- 공식 설명서 69: 사용자 설정 템플릿 생성하기(2026-12-05, PD-453). `파일 ▸ 템플릿으로 별도 저장`, `템플릿 선택 화면에 추가`(이름 입력 뒤 `나의 템플릿` 범주에 나타남), `저장`(이름과 위치)
- 공식 설명서 70: 섹션 추가 및 포맷 지정하기(2026-12-05, PD-453). 도구 막대 삽입의 `섹션 나누기`, 보기 단추의 `페이지 썸네일`, 문서 사이드바 구역 탭의 `새로운 섹션 생성`(`이 페이지로 시작`·`이 섹션 다음`)
- 공식 설명서 71: 이미지 편집하기(2026-12-05, PD-453). `포맷 ▸ 이미지 ▸ 도형으로 마스크`, `포맷 ▸ 이미지 ▸ 선택 항목으로 마스크`, 마스크 제어기와 `완료`, 이미지 조절 윈도우의 `이미지 재설정`. `마스크 편집`·`마스크 해제`·`원본 크기`는 이 쪽에 없다
- 공식 설명서 72: 문서 열기 또는 닫기(2026-12-05, PD-459). `파일 ▸ 열기`, `파일 ▸ 최근 사용 열기`(최대 10개)
- 공식 설명서 73: 목차(2026-12-05, PD-459). 도구 막대 `보기` 단추의 `목차`, 사이드바 `편집`·`목차 삽입` 단추, `삽입 ▸ 목차 ▸ 섹션`·`다음 항목으로 이동`, 포맷 사이드바 `목차` 탭
- 공식 설명서 74: 표 추가 또는 삭제하기(2026-12-05, PD-459). 도구 막대 `표 삽입` 단추 ▸ `표`
- 공식 설명서 75: 구판(5.2) 한국어 도움말 이미지 쪽과 영문 이미지 편집 쪽(2026-12-05, PD-459). `이미지 패널에서 마스크 편집을 클릭`, 마스크 제어기 `재설정`·`완료`, `이미지 재설정`. `원본 크기`는 Apple 커뮤니티 글 한 곳(정렬 탭의 `Original Size` 단추)에만 나온다
- 공식 설명서 76: 영문 사용자 설정 템플릿 설치·관리 쪽(2026-12-05, PD-459). 템플릿 파일 확장자 `.template`, 두 번 눌러 `Add to Template Chooser`. 한국어 쪽 `사용자 설정 템플릿 생성하기`(출처 69)는 확장자를 싣지 않는다
- 공식 설명서 97: 대상체 정렬·텍스트 상자·레이아웃 보기(2026-12-07, PD-471). `삽입 ▸ 텍스트 상자`, `정렬 ▸ 맨 앞으로 가져오기`(⇧⌘F)·`맨 뒤로 보내기`·`앞으로 가져오기`·`뒤로 보내기`·`대상체 정렬`·`대상체 배분`·`그룹화`·`잠금`, `보기 ▸ 레이아웃 보기`
