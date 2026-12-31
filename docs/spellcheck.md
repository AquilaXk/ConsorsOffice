# 맞춤법·교정 계약

이 문서는 문서·Pages 창의 오프라인 규칙 검사(`맞춤법 및 문법 검사`)와 사전 기반 맞춤법의 경계를 한곳에 적는다. 결정 근거는 `docs/policy-decisions.md`의 PD-396·PD-471·PD-515·PD-517·PD-570이다.

## 범위와 경계

| 항목 | 현재 구현 | 근거 |
| :--- | :--- | :--- |
| 사전 로딩 | 없음. 사전 파일(`.dic`·`.aff`)과 사전 로더가 없다. | `crates/consorsoffice-app/ui/index.html`의 `#doc-editor`는 `spellcheck="false"`로 브라우저 기본 검사를 끈다. 허용 라이선스 한국어 사전이 없어 사전 기반 검사는 모든 모듈에서 범위 밖이다(PD-396). |
| 사용자 사전 | 없음. 단어 추가·저장 경로와 저장 키가 없다. | 문서 옵션 저장 키는 `consorsoffice.doc-options` 하나이며 자동 고침·검사 옵션만 담고 사전·단어 목록은 담지 않는다. `사용자 지정 사전(C)…` 버튼은 오프라인 경계로 비활성 표시한다(`crates/consorsoffice-app/ui/doc-options.js`, PD-1150). |
| 언어 감지 | 없음. 규칙 검사는 문서 언어를 감지하지 않고 고정 규칙을 적용한다. | `crates/consorsoffice-app/ui/doc-ribbon-identical.js`의 `proofIssues`는 텍스트 노드만 훑는다. |
| 밑줄 표시 | 없음. 맞춤법 오류 점선 밑줄이나 오류 범위 표시를 그리지 않는다. | 편집기 `spellcheck="false"`; 오류는 대화상자 목록으로만 보여 준다. 일반 텍스트 밑줄 서식(`home-underline`)과 무관하다. |
| 제안·무시·추가 | 없음. 개별 제안 선택·무시·사전 추가가 없다. | 대화상자는 결과 목록과 `모두 바꾸기`·취소·닫기만 둔다(`doc-proof-dialog`). |

사전 기반 맞춤법·동의어 사전은 `docs/parity/doc.md`, `docs/parity/sheet.md`, `docs/parity/slide.md`, `docs/parity/hwp.md`, `docs/parity/pages.md`에서 모두 `범위 밖`(PD-396)이다. 구현된 `맞춤법 및 문법 검사`는 로컬 규칙 검사만 수행한다.

## 오프라인 규칙 검사 계약

- 명령은 `doc.spell-check` 하나이며 `crates/consorsoffice-app/ui/doc-ribbon-identical.js`가 등록한다.
- 규칙 표 `SPELL_FIXES`는 `안됩니다`→`안 됩니다`, `안되`→`안 돼`, `할수`→`할 수`, `될수`→`될 수`, `몇일`→`며칠`, `웬지`→`왠지` 여섯 쌍이다. 같은 쌍이나 빈 쌍을 두지 않는다.
- 올바른 낱말 안에 들어간 글자열은 바꾸지 않는다. `할수록`·`될수록`, `안되다`·`안되는`·`안되면`·`안되고`·`안되어`는 그대로 둔다. `안되`는 낱말 끝·비한글 뒤·`요`/`서` 앞에서만 `안 돼`로 바꾼다.
- 공백·문장 부호 규칙은 연속 공백, 문장 부호 앞 공백, 같은 영문 단어의 반복을 찾는다.
- 검사 대상은 편집기 본문의 보이는 텍스트 노드다. 숨김 요소(`hidden`)와 `footer`, `section[data-eo-hf]`, `section[data-eo-notes]`, `section[data-eo-comments]` 안의 텍스트는 건너뛴다.
- `모두 바꾸기`는 검사 결과를 한 번의 실행 취소 단위로 적용하고 `eo-doc-mutated` 이벤트를 보낸다. 취소·닫기는 문서를 바꾸지 않는다.
- 결과 목록은 최대 64개까지 보여 주고, 검사 항목 수는 요약 줄에 적는다.

## 모듈별 정합

| 모듈 | 맞춤법 검사 진입점 | 근거 |
| :--- | :--- | :--- |
| DOC | 검토 탭 `맞춤법 및 문법 검사`, 홈 탭 오른쪽 스트립 단추 | `crates/consorsoffice-app/ui/ribbon-chrome.js`, `crates/consorsoffice-app/ui/ribbon-home.js` |
| PAGES | 검토 탭 `맞춤법 및 문법 검사` | `crates/consorsoffice-app/ui/pages-commands.js` |
| SHEET | 없음. 검토 탭은 `번역`(`sheet.translate`)만 둔다. | `crates/consorsoffice-app/ui/ribbon-chrome.js`, `docs/parity/sheet.md` |
| SLIDE | 없음. 검토 탭은 `번역`(`slide.translate`)만 둔다. | `crates/consorsoffice-app/ui/ribbon-chrome.js`, `docs/parity/slide.md` |
| HWP·PDF·BASE·BOARD | 없음 | `docs/parity/hwp.md`, `docs/office-parity.md` |

## 설정·문서 상호 참조

- 문서 옵션의 `언어 교정` 탭은 자동 고침 옵션(치환 목록·대소문자·요일·Caps Lock·서수·대시)과 검사 옵션(대문자·숫자·주소 무시, 반복 단어 플래그, 현재 문서 숨김 등)을 `consorsoffice.doc-options`에 저장해 규칙 검사 규칙 표에 반영하며, 사전 기반 검사·문법 제안 엔진은 여전히 범위 밖이다(`crates/consorsoffice-app/ui/doc-options.js`, `crates/consorsoffice-app/ui/index.html`, PD-1150).
- 슬라이드 옵션의 `언어 교정` 탭은 자동 고침 옵션(치환 목록·대소문자·요일·Caps Lock·한/영·자동 서식)과 검사 옵션(대문자·숫자·주소 무시, 반복 단어 플래그, 입력 시 검사·오류 숨기기·혼동 단어·문법 표시)을 `consorsoffice.slide-options`에 저장하며 규칙 검사 규칙 표와 별개다(`crates/consorsoffice-app/ui/office-options.js`, `crates/consorsoffice-app/ui/index.html`, PD-1155).
- 시트 옵션의 `언어 교정` 탭은 자동 고침 옵션(치환 목록·대소문자·요일·Caps Lock·한/영·자동 서식)과 검사 옵션(대문자·숫자·주소 무시, 반복 단어 플래그, 사용할 사전의 언어 `ko-KR`)을 `consorsoffice.sheet-options`에 저장하며 규칙 검사 규칙 표와 별개다(`crates/consorsoffice-app/ui/office-options.js`, `crates/consorsoffice-app/ui/index.html`, PD-1166).
- 사전 기반 맞춤법 옵션은 `옵션 ▸ 언어` 등과 함께 `없음` 행으로 분리되어 있다(PD-570, `docs/parity/doc.md`).
- 검토 탭의 오프라인 규칙 검사 대화상자는 PD-515·PD-517에서 실제 동작으로 연결했고, 홈 스트립 단추는 `doc.spell-check` 명령을 그대로 부른다.
- 계약 시험은 `scripts/test-spellcheck-contract.mjs`다.
