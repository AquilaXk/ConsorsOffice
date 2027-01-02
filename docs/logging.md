# 로깅·진단 계약

이 문서는 ConsorsOffice가 실행 중 남기는 로그·진단 출력의 채널, 수준, 민감 정보 경계, 파일·순환 정책, 패닉·오류 보고 경로를 정리합니다(PD-859). 구조는 [architecture.md](architecture.md), 개발·검증 명령과 CI 로그 산출물은 [DEVELOPMENT.md](DEVELOPMENT.md), 정책 결정 근거는 [policy-decisions.md](policy-decisions.md)에 있습니다. 계약 시험은 `scripts/test-logging-contract.mjs`입니다.

## 채널과 수준

- **Rust 실행 파일**: 별도 로깅 크레이트(`log`·`tracing` 등)를 쓰지 않는다. 표준 출력(`println!`)은 사용자가 요청한 CLI 결과와 스모크 요약에만 쓰고, 진단·실패 문구는 표준 오류(`eprintln!`)로 보낸다. 로그 수준 필터와 타임스탬프는 없다.
- **앱 WebUI (`crates/consorsoffice-app/ui/`, `vendor/` 제외)**: `console.*` 호출이 0건이다. 사용자에게 보여 줄 실패는 토스트·상태 표시줄·대화상자로 전달한다.
- **한글 편집기 프레임 (`apps/hwp-studio/src/`)**: 복구 가능한 실패만 `console.warn` 21회, `console.error` 6회로 남긴다(18개 파일, 총 27회). `console.log`·`console.info`·`console.debug`·`console.trace`는 쓰지 않는다.
- **macOS Quick Look 확장 (`apps/quicklook/Sources/`)**: OSLog `Logger` 2개로 3회 기록한다. `info`는 미리보기 준비의 쪽 수·바이트 수, `warning`은 건너뛴 이유 코드만 남기며 모두 `privacy: .public` 스칼라다. `print`·`NSLog`·`os_log` 직접 호출은 없고 파일 이름·경로·문서 내용은 기록하지 않는다.
- **PDF 편집 워커**: 자식 프로세스의 표준 오류는 `Stdio::null()`로 버리고, 셸은 고정 문장만 받는다(PD-170). 워커 안의 파서 오류 상세는 페이지나 로그로 나가지 않는다.

### Rust 실행 파일

Rust 실행 파일의 로그·CLI 출력 지점은 47개 파일이다.

| 파일 | 채널 |
| :--- | :--- |
| `crates/consorsoffice-app/src/copilot/wire.rs` | stderr(Copilot HTTP/네트워크 진단) |
| `crates/consorsoffice-app/src/http_server.rs` | stdout(`--serve` 주소·안내), stderr(바인드 오류) |
| `crates/consorsoffice-app/src/hwp_session.rs` | stderr(네이티브 HWP 워커 패닉 격리·세션 진단) |
| `crates/consorsoffice-app/src/main.rs` | stdout(도움말·자체 점검·검사 JSON·부트스트랩), stderr(사용법·명령 오류) |
| `crates/consorsoffice-app/src/render_engine_ipc.rs` | stderr(렌더 엔진 IPC 직렬화 진단) |
| `crates/consorsoffice-app/src/sheet_session_json.rs` | stderr(시트 세션 JSON 직렬화 진단) |
| `crates/consorsoffice-desktop/src/confirm_dialog.rs` | stderr |
| `crates/consorsoffice-desktop/src/copilot_shared.rs` | stderr |
| `crates/consorsoffice-desktop/src/doc_hwp.rs` | stderr |
| `crates/consorsoffice-desktop/src/doc_pdf.rs` | stderr |
| `crates/consorsoffice-desktop/src/font_catalog.rs` | stderr |
| `crates/consorsoffice-desktop/src/font_styles.rs` | stderr |
| `crates/consorsoffice-desktop/src/main.rs` | stdout(`--version`), stderr(시작 초기화 오류) |
| `crates/consorsoffice-desktop/src/mcp_register.rs` | stderr |
| `crates/consorsoffice-desktop/src/menu_state.rs` | stderr |
| `crates/consorsoffice-desktop/src/new_document_link.rs` | stderr |
| `crates/consorsoffice-desktop/src/open_feedback.rs` | stderr |
| `crates/consorsoffice-desktop/src/page_screenshot.rs` | stdout(진단 CLI JSON), stderr(진단 CLI 오류) |
| `crates/consorsoffice-desktop/src/pdf_edit_engine.rs` | stderr |
| `crates/consorsoffice-desktop/src/pdf_edit_job.rs` | stderr |
| `crates/consorsoffice-desktop/src/pdf_edit_os.rs` | stderr |
| `crates/consorsoffice-desktop/src/pdf_edit_supervisor.rs` | stderr |
| `crates/consorsoffice-desktop/src/pdf_export.rs` | stderr |
| `crates/consorsoffice-desktop/src/pdf_job.rs` | stderr |
| `crates/consorsoffice-desktop/src/print_sources.rs` | stderr |
| `crates/consorsoffice-desktop/src/print_webview.rs` | stderr |
| `crates/consorsoffice-desktop/src/printer_options.rs` | stderr |
| `crates/consorsoffice-desktop/src/recovery.rs` | stderr |
| `crates/consorsoffice-desktop/src/save_error.rs` | stderr |
| `crates/consorsoffice-desktop/src/save_file.rs` | stderr |
| `crates/consorsoffice-desktop/src/session_end_windows.rs` | stderr |
| `crates/consorsoffice-desktop/src/single_instance/unix.rs` | stderr |
| `crates/consorsoffice-desktop/src/single_instance/windows.rs` | stderr |
| `crates/consorsoffice-desktop/src/smoke.rs` | stdout(스모크 요약), stderr(스모크 실패·시간 초과) |
| `crates/consorsoffice-desktop/src/smoke_steps.rs` | stderr(스모크 경고) |
| `crates/consorsoffice-desktop/src/update_check.rs` | stderr |
| `crates/consorsoffice-desktop/src/update_install.rs` | stderr |
| `crates/consorsoffice-desktop/src/user_templates.rs` | stderr |
| `crates/consorsoffice-desktop/src/window_commands.rs` | stderr |
| `crates/consorsoffice-formats/src/deflate.rs` | stderr(압축 해제 진단) |
| `crates/consorsoffice-formats/src/doc_engine/oss_backend/layout.rs` | stderr(문서 레이아웃·렌더 진단) |
| `crates/consorsoffice-formats/src/hwp_engine/rhwp_compat/error.rs` | stderr(HWP 파서·직렬화 진단) |
| `crates/consorsoffice-formats/src/ingest_gate.rs` | stderr(입력 상한·게이트 진단) |
| `crates/consorsoffice-formats/src/sheet_engine/oss_backend/engine.rs` | stderr(시트 파서 진단) |
| `crates/consorsoffice-formats/src/sheet_engine/oss_backend/writer.rs` | stderr(XLSX 저장 진단) |
| `crates/consorsoffice-formats/src/slide_engine/media_stream.rs` | stderr(슬라이드 미디어 스트림 진단) |
| `crates/consorsoffice-formats/src/zip_codec.rs` | stderr(ZIP 코덱 진단) |

stderr 접두사는 `save:`, `open:`, `new document:`, `confirm:`, `doc hwp:`, `doc pdf:`, `fonts:`, `pdf edit:`, `pdf export:`, `recovery:`, `user_templates:`, `single_instance:`, `update check:`, `update install:`, `update download:`, `print_webview:`, `session_end:`, `[menu]`, `recent:`, `window:`, `enterprise policy:`, `copilot-prefs:`, `error:`, `MCP server error:`, `Self-test failed:`, `Inspect error:`, `Bootstrap error:`, `Failed to bind`, `error: port`처럼 어느 영역의 출력인지 드러내는 문자열로 시작한다.

### 한글 편집기 프레임

| 파일 | warn | error |
| :--- | ---: | ---: |
| `apps/hwp-studio/src/command/char-convert.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/column-break.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/column-settings.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/convert-editable.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/date-time-model.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/date-time.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/document-info.ts` | 2 | 0 |
| `apps/hwp-studio/src/command/file-name.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/print-pages.ts` | 0 | 1 |
| `apps/hwp-studio/src/command/safe-cut.ts` | 3 | 0 |
| `apps/hwp-studio/src/command/section-break.ts` | 1 | 0 |
| `apps/hwp-studio/src/command/sort-model.ts` | 0 | 1 |
| `apps/hwp-studio/src/command/sort.ts` | 1 | 0 |
| `apps/hwp-studio/src/core/font-loader.ts` | 1 | 0 |
| `apps/hwp-studio/src/core/wasm-bridge.ts` | 1 | 0 |
| `apps/hwp-studio/src/embed/file-drop.ts` | 1 | 0 |
| `apps/hwp-studio/src/embed/open-pipeline.ts` | 3 | 3 |
| `apps/hwp-studio/src/main.ts` | 1 | 1 |

18개 파일 27회(`warn` 21, `error` 6)다. 한글 엔진은 네이티브 Rust 세션(`crates/consorsoffice-app/src/hwp_session.rs`)에서 `catch_unwind`로 패닉을 격리하고 구조화된 오류 코드만 반환한다(PD-1095). 문서 바이트·파일 이름·문서 내용은 넣지 않는다. 렌더러 진단 전역(`window.__renderBackend`·`__renderBackendFallbackReason`·`__rendererSelection`)은 `apps/hwp-studio/src/main.ts`의 `import.meta.env.DEV` 분기 안에서만 설정한다.

### macOS Quick Look

| 파일 | 로그 |
| :--- | :--- |
| `apps/quicklook/Sources/Preview/HwpPreviewProvider.swift` | `info` 1회(준비된 쪽 수·바이트 수), `warning` 1회(건너뛴 이유) |
| `apps/quicklook/Sources/Thumbnail/HwpThumbnailProvider.swift` | `warning` 1회(건너뛴 이유) |

## 환경 변수와 설정

앱 코드가 읽는 로깅 환경 변수는 없다. 로그 수준, 출력 파일 위치, 순환 크기를 바꾸는 런타임 설정도 없다. `CONSORSOFFICE_HEADLESS`는 창 대신 헤드리스 동작을 고르는 변수이며 로그 제어와 무관하다. Rust 표준 런타임의 `RUST_BACKTRACE`는 기본 패닉 훅의 백트레이스 표시를 바꾸지만 앱이 직접 읽지 않는다.

앱은 텔레메트리·원격 로그 전송을 하지 않는다. 모든 진단은 실행한 기기의 프로세스 표준 출력·표준 오류, 브라우저 콘솔, OSLog 안에만 머문다.

## 민감 정보

1. **문서 내용·비밀 값**: 문서 원문, 문서 바이트, 셀 값, 편집 텍스트, 암호, API 키, Bearer 토큰을 로그·오류 문구·진단 이벤트에 쓰지 않는다.
2. **Copilot 오류 마스킹**: `crates/consorsoffice-app/src/copilot/wire_error.rs`의 `mask_secrets`가 `Bearer <토큰>`, 알려진 API 키 접두사, `?key=<값>`을 `[REDACTED]`로 바꾼다. 응답 본문 오류는 `extract_error_detail`, 응답 오류는 `crates/consorsoffice-app/src/copilot/providers.rs`, 스트림 오류는 `crates/consorsoffice-app/src/copilot/stream.rs`에서 같은 마스킹을 거친다. 마스킹 시험은 `wire_error.rs`의 단위 시험에 있다.
3. **암호**: `apps/hwp-studio/src/embed/password-open.ts`는 원본 오류를 화면이나 콘솔로 넘기지 않고 고정 문장으로 줄인다. `apps/hwp-studio/src/embed/save-password.ts`의 암호는 저장·로그·오류 문구·임베드 포트 전송 대상이 아니다.
4. **API 키**: `crates/consorsoffice-desktop/src/copilot_shared.rs`는 키를 프로세스 메모리에만 둔다. 디스크 기본 설정 JSON은 `apiKey`를 거부하고 손상된 설정은 `copilot-prefs: ignoring invalid disk prefs` 한 줄만 남긴다. 아키텍처 설명은 [architecture.md](architecture.md)의 키·원격 개인정보 보호 절과 PD-264·PD-360에 있다.
5. **경로**: WebView·페이지·대화상자·네트워크는 파일 이름만 받는다(PD-088). 전체 경로가 로컬 stderr에 남는 곳은 저장 실패(`crates/consorsoffice-desktop/src/save_error.rs`의 `SaveError::from_io`)와 PDF 편집 병합 파일 읽기 실패(`crates/consorsoffice-desktop/src/pdf_edit_job.rs`의 `read_pdfs`) 두 곳이다. 열기 실패(`crates/consorsoffice-desktop/src/window_commands.rs`의 `open_failure`)는 파일 이름과 운영체제 오류만 남기고 전체 경로는 남기지 않는다. 구조 시험 `crates/consorsoffice-desktop/src/path_leak_tests.rs`가 `eprintln!` 밖의 경로 포맷과 오류 생성자 인자의 경로를 막는다(PD-124·PD-133).
6. **로컬 진단 CLI**: `--inspect`와 `--screenshot`은 사용자가 명시한 파일 경로를 자기 출력(JSON·stderr)에 담을 수 있다. 이 출력은 로컬 CLI 호출에만 쓰고 WebView·네트워크로 보내지 않는다.
7. **Quick Look**: 파일 이름·경로·문서 내용을 OSLog에 남기지 않는다. 미리보기 제목은 Quick Look 응답의 `title`로만 쓰고 로그 인자에 넣지 않는다.

## 로그 파일과 순환

앱은 로그 파일을 만들지 않는다. Rust 소스에 파일 로그 작성기나 로깅 크레이트가 없고, 한글 편집기·Quick Look도 파일에 로그를 쓰지 않는다. 따라서 앱이 순환할 파일이 없다.

Windows 릴리스 실행 파일은 `crates/consorsoffice-desktop/src/main.rs`의 `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`로 콘솔 하위 시스템을 쓰지 않는다. 탐색기에서 실행하면 표준 오류가 붙지 않아 `eprintln!` 로그를 볼 수 없다. 현재 파일 로그 대체 수단은 없고, 터미널에서 리다이렉트해 실행하거나 개발 빌드·`--smoke`로 진단한다.

검증·CI 로그는 앱 런타임 로그가 아니라 스크립트와 워크플로가 만드는 산출물이다. 위치와 보관은 [DEVELOPMENT.md](DEVELOPMENT.md)에 적는다.

| 경로 | 만드는 곳 | 보관 |
| :--- | :--- | :--- |
| `artifacts/macos-launch-smoke/` | macOS 기동 스모크의 앱·`open` stdout/stderr, 요약 | 실패 시 7일 아티팩트 업로드 |
| `artifacts/linux-appimage-smoke/` | Linux AppImage 스모크의 앱 stdout/stderr, 요약 | 실패 시 7일 아티팩트 업로드 |
| `$RUNNER_TEMP/linux-gui-smoke-logs` | Linux GUI 스모크의 드라이버·앱 stdout/stderr, 요약 | 실패 시 아티팩트 업로드 |
| `artifacts/windows-installer-lifecycle/` | Windows 설치기 수명주기 `lifecycle.log`·`summary.txt`·설치된 스모크 stdout/stderr | 실패 시 아티팩트 업로드 |

러너가 회차마다 새 작업 공간을 만들고 실패 산출물의 만료를 관리하므로 스크립트가 로그를 회전하지 않는다.

## 패닉·오류 보고 경로

Rust 패닉은 기본 패닉 훅이 스레드 이름·위치·메시지를 표준 오류로 출력한다. 앱은 별도 패닉 훅, 충돌 보고 파일, 원격 보고를 두지 않는다. 경계마다 `catch_unwind`로 패닉을 고정 오류로 바꾼다.

| 상황 | 경로 | 페이지·사용자에게 보이는 것 |
| :--- | :--- | :--- |
| C-ABI 경계 패닉 | `crates/consorsoffice-app/src/ffi.rs`의 `catch_unwind` | 고정 `PANIC_JSON` |
| `--serve` HTTP 작업자 패닉 | `crates/consorsoffice-app/src/http_server.rs`의 `catch_unwind` | 고정 500 JSON(`internal_error`) |
| Tauri 명령 작업자 실패 | `crates/consorsoffice-desktop/src/main.rs`의 `ipc_dispatch` `JoinError` 변환 | `엔진 작업을 실행하지 못했습니다` 오류 |
| PDF 내보내기·쪽 변환 패닉 | `crates/consorsoffice-desktop/src/pdf_job.rs`의 `guarded`, `crates/consorsoffice-desktop/src/doc_pdf.rs`의 `catch_unwind` | 고정 `MSG_CONVERT_PANICKED`, stderr 한 줄 |
| 첫 쪽 미리보기 패닉 | `crates/consorsoffice-desktop/src/save_file.rs`의 `catch_unwind` | 원본 바이트로 저장 계속, 확장자·사유만 stderr |
| PDF 편집 워커 패닉 | `crates/consorsoffice-desktop/src/pdf_edit_worker.rs`·`crates/consorsoffice-desktop/src/pdf_edit_supervisor.rs`의 `catch_unwind` | 고정 `MSG_PANIC`·작업자 종료 문장 |
| 최근 문서 미리보기 작업자 패닉 | `crates/consorsoffice-desktop/src/preview/bounded.rs` | `RenderError::Panicked`, 카드 없음 |
| Quick Look Rust 패닉 | `apps/quicklook/rust/src/lib.rs`의 `guarded`, `apps/quicklook/rust/src/bounded.rs`의 `catch_unwind` | `STATUS_RENDER_FAILED`, 시스템 기본 아이콘·미리보기 |
| 한글 네이티브 세션 패닉 | `crates/consorsoffice-app/src/hwp_session.rs`의 `std::panic::catch_unwind`, `apps/hwp-studio/src/embed/rpc-router.ts`의 `serializeEmbedRpcHandlers` | 워커 패닉 격리와 RPC 오류 |
| 앱 WebUI 오류 | 토스트·상태 표시줄·대화상자 | 사용자 문장, 경로 없음 |

PDF 편집 워커의 파서 오류는 `crates/consorsoffice-desktop/src/pdf_edit_inspect.rs`에서 고정 문장(`MSG_ENCRYPTED`·`MSG_UNREADABLE`)으로 바꾼다. 워커 표준 오류를 버리므로 상세를 로그에 남기지 않는다.

## 문서 상호 참조

- 경로·오류 문구 경계: PD-088, PD-124, PD-133, `crates/consorsoffice-desktop/src/path_leak_tests.rs`
- 업데이트·설치 상세 로그: PD-103
- 첫 쪽 미리보기 실패 처리: PD-132
- 최근 문서 미리보기 작업자 경계: PD-142
- PDF 편집 워커와 고정 오류 문장: PD-170
- API 키 비노출과 원격 개인정보 치환: PD-264, PD-360, `crates/consorsoffice-app/src/copilot/wire_error.rs`
- 한글 편집기 네이티브 세션 격리·암호 비노출: `crates/consorsoffice-app/src/hwp_session.rs`, `apps/hwp-studio/src/embed/password-open.ts`, `apps/hwp-studio/src/embed/save-password.ts`
- 계약 시험: `scripts/test-logging-contract.mjs`

## 변경 규칙

새 Rust 진단은 `eprintln!`에 영역 접두사를 붙이고, 표준 출력은 CLI 결과나 스모크 요약에만 더한다. 앱 WebUI에는 `console.*`를 넣지 않는다. 한글 편집기 새 로그는 `console.warn`·`console.error`만 쓰고 문서 내용·경로·토큰을 인자에 넣지 않는다. 로깅 크레이트, 로깅 환경 변수, 파일 로그·순환, 새 민감 정보 예외를 도입하려면 이 문서와 `scripts/test-logging-contract.mjs`, `docs/policy-decisions.md`를 같은 변경에서 갱신한다.
