# 오류 처리 계약

오류 분류, 사용자 문구와 내부 진단의 경계, 패닉·예외 경계, 실패 시 데이터 보존, 재시도 정책을 한곳에 정리한다. 마지막 코드 대조는 2026-12-25이며, 결정 이력은 [policy-decisions.md](policy-decisions.md)에 있다.

## 1. 오류 분류와 표면

| 표면 | 위치 | 모양과 분류 |
| :--- | :--- | :--- |
| 엔진 오류 | `crates/consorsoffice-formats/src/error.rs` | `ConsorsOfficeError` 15종(`EmptyPayload`·`PayloadTooLarge`·`UnsupportedExtension`·`SignatureMismatch`·`InvalidUtf8`·`CorruptedContainer`·`SecurityViolation`·`DecompressionBombDetected`·`ResourceBudgetExceeded`·`EncryptedDocumentUnsupported`·`EncryptedOoxmlUnknownKind`·`WrongPassword`·`XxeOrExternalEntityDetected`·`FormulaError`·`InvalidArgument`). `Display`는 사용자용 한국어 문장이며 `(Fail-Closed)` 같은 내부 표기를 넣지 않는다. |
| `--serve` HTTP | `crates/consorsoffice-app/src/http_server.rs` | `200 OK`, `400 Bad Request`(엔진 오류, `{"status":"error","error":...,"message":...}`), `403 Forbidden`(`forbidden`), `404 Not Found`(`not_found`), `413 Payload Too Large`(`payload_too_large`), `500 Internal Server Error`(`internal_error`), `503 Service Unavailable`(`service_unavailable`). SSE 오류는 `event: error`와 같은 `status`·`error`·`message` 본문이다. |
| 데스크톱 IPC | `crates/consorsoffice-desktop/src/main.rs`·`window_commands.rs` | `IpcError`·`WindowError`는 `{"status":"error","message":...}`. 문장은 고정 한국어이고 경로·운영체제 오류·패닉 상세는 `eprintln!`에만 남긴다. |
| C-ABI | `crates/consorsoffice-app/src/ffi.rs` | 성공은 명령 JSON, 거부는 `{"ok":false,"error":...}`, 패닉 경계는 고정 `PANIC_JSON`. |
| MCP | `crates/consorsoffice-app/src/mcp/server.rs` | JSON-RPC 오류 코드 `-32700`(파싱)·`-32600`(잘못된 요청)·`-32601`(메서드 없음)·`-32602`(매개변수)·`-32002`(초기화 전). |
| 셀 오류 값 | `crates/consorsoffice-formats/src/sheet_engine/types.rs` | 표준 오류 리터럴(`#REF!`·`#NAME?`·`#VALUE!`·`#DIV/0!`·`#NUM!`·`#N/A`·`#SPILL!`·`#CALC!` 등)과 차단 함수용 `#BLOCKED!`·`#CONNECT!`(PD-318). 순환 참조는 `#NUM!`로 표시하고 `circular` 플래그로 따로 알린다(PD-335). |

## 2. 사용자 노출 문구와 내부 오류 분리

- 페이지와 대화상자에는 고정 한국어 문장과 파일 이름만 들어간다. 전체 경로, 운영체제 오류 원문, 파서·엔진의 상세, 패닉 메시지와 소스 위치는 표준 오류(`eprintln!`)에만 남긴다(PD-088, PD-124, PD-133).
- 셸이 띄우는 네이티브 오류·확인 창의 제목·본문·단추는 Rust 상수가 소유한다. 페이지는 `SaveError`의 사유 한 문장, `open_feedback`의 열기 실패 문장, `ConfirmKind` 이름만 주고받는다(PD-120, PD-133, PD-136, PD-139).
- 저장 실패 문장은 `SaveError`가 `io::ErrorKind`로 고른다. 디스크 공간 부족, 쓰기 권한 없음, 폴더 덮어쓰기(Pages 디렉터리 번들은 다른 이름으로 저장 안내), 그 밖의 파일 이름만 든 일반 문장이다.
- 열기 실패 문장은 `open_feedback`이 정한다. 지원하지 않는 형식은 `지원하지 않는 형식입니다 (파일 이름)`, 나머지는 `파일 로드 실패: 파일을 찾을 수 없습니다 (파일 이름)` 형식이다.
- 엔진 오류 `Display`에는 `Fail-Closed` 같은 내부 정책 용어를 두지 않는다. 셸 명령 오류에는 `호출 토큰`, `IPC`, `백엔드`, `데스크톱 셸` 같은 구현 용어와 `{err}` 보간을 두지 않는다(PD-110). 상세가 필요하면 로그에 남기고 고정 문장을 돌려준다.
- 대화상자·페이지 오류를 만드는 셸 소스는 `crates/consorsoffice-desktop/src/path_leak_tests.rs`가 검사한다. `eprintln!` 밖의 `.display()`, `IpcError::new`·`WindowError::new` 인수의 경로, `{err}`·`{error}`·`{e}` 보간, `호출 토큰`·`Fail-Closed` 문자열 표기를 막는다.
- 앱 WebUI 전송 계층의 연결 실패는 `연결할 수 없습니다. 앱을 다시 시작해 주세요.`, 응답 처리 실패는 `응답을 처리하지 못했습니다. 다시 시도해 주세요.`, 요청 처리 실패는 `요청을 처리하지 못했습니다. 다시 시도해 주세요.`다. 화면의 `[요청 거부]` 접두사는 실패한 컨트롤 옆에 같은 문장을 보인다(PD-110).

## 3. 패닉·예외 경계

| 경계 | 파일 | 실패 시 |
| :--- | :--- | :--- |
| HTTP 연결 작업 | `crates/consorsoffice-app/src/http_server.rs` | `catch_unwind`가 `500 Internal Server Error`와 `internal_error` 고정 본문을 쓴다. 동시 슬롯 32개가 차면 `503`과 `service_unavailable`을 바로 돌려준다. |
| C-ABI | `crates/consorsoffice-app/src/ffi.rs` | 바깥 `catch_unwind`가 `PANIC_JSON`을, 그마저 실패하면 널 포인터를 돌려준다. |
| 데스크톱 엔진 IPC | `crates/consorsoffice-desktop/src/main.rs` | `spawn_blocking` 작업이 패닉이나 취소로 끝나면 상세를 로그에 남기고 `요청을 처리하지 못했습니다. 다시 시도해 주세요.`를 돌려준다. |
| PDF 편집 워커 | `crates/consorsoffice-desktop/src/pdf_edit_worker.rs`·`pdf_edit_supervisor.rs` | 워커와 감독자가 `catch_unwind`로 막고 `MSG_PANIC`, 시간·메모리·비정상 종료는 각각 `MSG_TIMEOUT`·`MSG_MEMORY`·`MSG_WORKER_DIED` 고정 문장을 돌려준다. |
| PDF 내보내기 | `crates/consorsoffice-desktop/src/pdf_job.rs`·`pdf_export.rs` | `guarded`가 변환 패닉을 `MSG_CONVERT_PANICKED`로 바꾸고 작업을 정리한다. 쪽 변환 스레드가 패닉해도 내보내기 실패로 끝난다. |
| 첫 쪽 미리보기 | `crates/consorsoffice-desktop/src/save_file.rs`·`save_thumbnail.rs`·`preview/bounded.rs` | 미리보기 생성 패닉은 저장을 실패시키지 않고 원본 바이트로 저장한다. 시작 창 카드 렌더는 `RenderError::Panicked`로 실패한다. |
| macOS 빠른 보기 | `apps/quicklook/rust/src/lib.rs`·`bounded.rs` | 모든 C 경계를 `catch_unwind`로 막고 `STATUS_RENDER_FAILED`를 돌려준다. 릴리스 프로필은 `panic = "abort"`를 쓰지 않는다. |
| 한글 편집기 네이티브 세션 | `crates/consorsoffice-app/src/hwp_session.rs`·`apps/hwp-studio/src/embed/rpc-router.ts` | 네이티브 `hwp_session` 명령은 32 MiB 스택 워커 풀의 `catch_unwind` 경계와 세션 소유자 격리로 막고, 임베드 RPC는 `serializeEmbedRpcHandlers`로 직렬화한다(PD-1095). |

## 4. 실패 시 데이터 보존과 롤백

- **원자적 저장**: `crates/consorsoffice-desktop/src/save_file.rs`의 `write_document_bytes`는 같은 폴더에 `.<pid>-<counter>-<nanos>.consorsoffice-saving` 임시 파일을 `create_new`로 만들고 쓰기·`sync_all`·이름 바꾸기 순서로 저장한다. 어느 단계든 실패하면 임시 파일을 지우고 원본을 그대로 둔다. 디렉터리·위험한 심볼릭 링크는 쓰기 전에 거부한다(PD-093, PD-109, PD-261).
- **저장 전 검증**: `SaveRequest`는 다음에 여는 엔진이 받아들이는지 먼저 확인한다. 실패하면 화면에는 `문서 형식을 확인하지 못해 저장하지 않았습니다. 기존 파일은 그대로 두었습니다.`만 보이고 엔진 원인은 로그에 남긴다(PD-109).
- **외부 변경 충돌**: 제자리 저장은 열 때의 지문과 디스크 상태를 비교한다. 바뀌었거나 사라졌으면 원본을 덮지 않고 `(충돌 복구 YYYYMMDD-HHMMSS)` 별도 문서에 미동기화 입력을 보관하거나, 원본 덮어쓰기·저장 취소를 고른다. 덮어쓰기를 세 번 묻는 동안 파일이 계속 바뀌면 별도 복구 문서로 보관한다. 복구 문서는 `create_new`로 만들고 이름 충돌 시 `-2..-64`, 원본 폴더를 쓸 수 없으면 앱 데이터의 `conflict-recovery/`에 최대 64개를 둔다(PD-541).
- **PDF 분할**: `pdf_edit_job.rs`의 `write_split`은 이름 중복·이미 있는 파일을 먼저 거부하고, 파일마다 `create_new`로 만든 뒤 하나라도 실패하면 이번 호출이 만든 파일만 지운다. 실패한 분할은 세션을 바꾸지 않는다(PD-170).
- **PDF 내보내기**: `pdf_job.rs`는 마지막 쪽까지 변환한 뒤에만 원자적으로 쓴다. 중간에 실패하거나 취소하면 작업을 버리고 기존 파일을 그대로 둔다(PD-123).
- **열기 실패**: 디코딩·검증은 상태를 바꾸기 전에 끝낸다. 손상·미지원·보안 차단 파일은 `파일 열기 실패:`만 표시하고 현재 문서와 변환기 결과 상자를 바꾸지 않는다(PD-075).
- **코파일럿 적용**: 연산 목록이 중간에 실패하면 직전 스냅숏으로 `internal-rollback` 복원한다. 그사이 사용자의 편집으로 이력이 움직였으면 덮어쓰지 않고 실패를 알린다(PD-264).

## 5. 재시도 정책

| 대상 | 횟수와 간격 | 재시도 조건 | 멈춤 조건 |
| :--- | :--- | :--- | :--- |
| 코파일럿 모델 전송(`copilot/llm_client.rs`·`wire_error.rs`) | 최대 3회 재시도(총 4회 시도). `Retry-After`가 있으면 그 값(상한 60초), 없으면 200ms부터 지수 백오프(상한 8초)에 0.9~1.1 지터 | HTTP 408·429·5xx, 네트워크 오류, 전체 마감이 아닌 시간 초과, 루프백이 아닌 연결 거부. 스트림은 아직 조각이 없는 `seq == 0`일 때만 | 400·401·403·404 등 다른 상태, `NON_RETRYABLE_CODES`(할당량·인증·권한·잘못된 요청·문맥 초과·정책 위반·모델 없음), 문맥 초과 본문, 루프백 연결 거부, 보안·예산·프로토콜·TLS 오류, 취소. `suggest_next`는 재시도하지 않는다(PD-483) |
| PDF 내보내기 글꼴 부분집합(`pdf_export.rs`) | 같은 쪽을 한 번만 다시 변환 | 글꼴 부분집합 실패(`SubsetError`)일 때 글자를 윤곽선으로 다시 그림 | 두 번째 실패나 다른 오류는 내보내기 전체 실패. 쪽을 건너뛰어 빈 쪽이 생기지 않는다(PD-114) |
| CI Tauri 묶음 다운로드(`scripts/retry-on-download-failure.mjs`) | 최대 3회 시도, 기본 15초에서 두 배씩 | 묶음 단계 출력에 다운로드 오류(408·429·5xx, 연결·타임아웃·DNS·EOF)가 있을 때만 | 컴파일·시험 실패와 그 밖의 묶음 오류는 바로 실패(PD-118) |
| 저장·열기 | 자동 재시도 없음 | 사용자가 다시 실행 | 충돌 덮어쓰기 확인은 최대 3번 뒤 별도 복구 문서 보관, 저장 실패는 사유를 보이고 수정 상태 기준선을 유지 |

## 6. 모듈별 정합(DOC·SHEET·SLIDE·HWP·PDF·BASE·BOARD)

| 모듈 | 열기 실패 | 저장·내보내기 실패 | 참고 |
| :--- | :--- | :--- | :--- |
| DOC·SHEET·SLIDE | `파일 열기 실패: 파일 이름 — 사유` | `문서 저장 실패 (<형식>): 사유`, 취소는 `문서 저장 취소 (<형식>): 저장 위치를 선택하지 않았습니다` | `workspace-tools.js`·`app.js`·`export-dialog.js`. 실패·취소 시 저장 기준선을 갱신하지 않는다(PD-073). |
| HWP | `파일 열기 실패: 파일 이름 — 사유`, 취소는 `파일 열기를 취소했습니다 (파일 이름)` | `문서 저장 실패 (HWP): 사유`, 검증 실패는 HWP 대체 저장을 묻고, 비밀번호 문서 원본 덮어쓰기는 다른 이름으로 저장을 안내 | `hwp-session.js`. 저장할 바이트를 네이티브 `hwp_session` IPC(`verifyBytes`)로 다시 읽어 검증한 뒤에만 전달하고, 실패·취소 시 수정 상태와 자동 저장본을 유지한다(PD-085, PD-120, PD-1095). |
| PDF | 원본 객체 편집이 거부되면 `원본 PDF 편집 불가: 사유 (읽어 온 텍스트만 편집합니다)`를 상태줄에 붙이고 텍스트 모델로 계속한다 | `문서 저장 실패 (PDF): 사유`, 검색 가능 PDF 내보내기는 `PDF 내보내기 실패: 사유` | `pdf-edit.js`·`pdf_job.rs`·`pdf_edit_budget.rs`. 암호화·한도 초과·손상 사유는 고정 문장으로 돌려주고 파일 이름·경로를 넣지 않는다(PD-170). |
| BASE·BOARD | 패키지 모델이 틀리면 `파일 열기 실패: 파일 이름 — 사유`이고 교체하기 전에 전체를 검증한다 | `문서 저장 실패 (EOBASE/EOBOARD): 사유`, 내보내기는 `내보내기 실패 (<형식>): 사유` | `base-board-host.js`·`base-import.js`·`base-studio.js`·`board-studio.js`. 가져오기는 새 테이블·추가·바꾸기 모두 검증을 마친 뒤에만 상태를 바꾼다(PD-265, PD-357). |

모든 모듈의 파일 열기·저장 실패 문장에는 전체 경로가 없다. 셸이 붙인 파일 이름만 표시하고, 경로와 운영체제 원문은 로그에 남긴다(PD-088).

## 7. 설정·문서 상호 참조

- 구조와 셸 경계는 [architecture.md](architecture.md) 3·6·7절, 포맷별 거부 상한은 [format-support.md](format-support.md), 사용자 동작은 [product-spec.md](product-spec.md)에 있다.
- 관련 정책 결정: PD-073(저장 실패 표시·기준선), PD-075(열기 실패 시 상태 보존), PD-088(경로 비노출), PD-093·PD-109(원자적 저장·저장 전 검증), PD-110(사용자 문구), PD-114(PDF 글꼴 대체 재시도), PD-118(CI 다운로드 재시도), PD-120·PD-123·PD-124·PD-133·PD-136·PD-139(대화상자·열기·저장·인쇄 문구), PD-170(PDF 워커 예산·격리), PD-264(코파일럿 롤백), PD-318·PD-335(셀 오류 값), PD-483(전송 오류 분류·재시도), PD-541(충돌 복구 문서), PD-711(충돌 복구 경로 계약).
- 상한과 문구의 수치가 서로 묶인 곳은 `scripts/test-file-size-limits.mjs`, `scripts/test-retry-on-download-failure.mjs`, `scripts/test-webui-desktop-bridge.mjs`, `scripts/test-webui-menu-keyboard.mjs`, `scripts/test-copilot-rollback-pd264.mjs`, `scripts/test-webui-pdf-edit.mjs`, `scripts/test-webui-security-ipc.mjs`가 지킨다.

## 8. 계약 시험

`scripts/test-error-handling-contract.mjs`가 이 문서와 소스의 표기·경계를 대조한다. 엔진 오류 15종과 내부 용어 부재, 셸 오류 생성자의 경로·원오류 보간·내부 용어 금지, 패닉 경계 고정 문장, 원자적 저장·충돌 복구·PDF 분할 정리, 재시도 횟수·분류, 모듈별 문구 접두사, 문서가 인용한 경로와 PD 존재를 확인한다. 셸 쪽 구조 검사는 `crates/consorsoffice-desktop/src/path_leak_tests.rs`가 함께 맡는다.
