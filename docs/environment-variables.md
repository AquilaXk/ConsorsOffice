# 환경 변수 계약

이 문서는 코드·스크립트·테스트·CI 워크플로가 읽거나 자식 프로세스에 넘기는 환경 변수를 한자리에 모은다. 표의 변수 이름은 `scripts/test-env-vars-contract.mjs`가 소스에서 읽은 목록과 대조한다. 새 변수를 읽는 코드를 넣으면 같은 변경에서 이 표와 `.env.example`을 함께 고친다.

Cargo·rustc가 빌드 때 주입하는 `CARGO_*`·`OUT_DIR` 값과 화면 빌드 도구의 `import.meta.env.*`는 프로젝트 설정이 아니므로 표에서 뺀다. 비밀값은 이름만 적는다. 값이나 예시값은 문서·코드·`.env.example` 어디에도 두지 않는다.

## 앱 런타임

| 변수 | 분류 | 기본값 | 필수 | 용도 | 소스 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CONSORSOFFICE_HEADLESS` | 런타임 | 없음 | 아니오 | 값이 있으면 `--serve`가 아닌 앱 시작을 헤드리스로 판정한다. `CI`도 같은 판정에 쓴다. | `crates/consorsoffice-app/src/main.rs` |
| `CI` | 표준 | 없음 | 아니오 | CI 실행 표시. 헤드리스 판정과 글꼴 검증 실패 처리에 함께 쓴다. | `crates/consorsoffice-app/src/main.rs`, `crates/consorsoffice-desktop/src/pdf_fonts.rs` |
| `CONSORSOFFICE_ENTERPRISE_POLICY` | 정책 | 없음 | 아니오 | 앱 데이터 폴더의 기업 정책 파일 대신 읽을 정책 JSON 경로. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_PROXY` | 정책 | 없음 | 아니오 | 정책보다 먼저 쓰는 HTTP CONNECT 프록시 주소. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_CA_BUNDLE` | 정책 | 없음 | 아니오 | 정책보다 먼저 쓰는 TLS 검사용 CA PEM 경로. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_PROVIDER` | 정책 | 없음 | 아니오 | 정책 파일의 Copilot 제공자 값을 덮어쓴다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_BASE_URL` | 정책 | 없음 | 아니오 | 정책 파일의 모델 서버 기본 주소를 덮어쓴다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_MODEL` | 정책 | 없음 | 아니오 | 정책 파일의 모델 이름을 덮어쓴다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_PII_MODE` | 정책 | `optional` | 아니오 | Copilot 개인정보 보호 모드(`optional`·`mandatory`·`block_egress`)를 설정하거나 강화한다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_REQUIRE_ZDR` | 정책 | `false` | 아니오 | `1`/`true`일 때 무보존(ZDR) 전송 규칙과 검증된 호스트 제한을 강제한다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_COPILOT_ZDR_ATTESTED_HOSTS` | 정책 | 없음 | 아니오 | ZDR 계약이 확인된 추가 호스트 목록(쉼표 구분)을 지정한다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_NETWORK_MODE` | 정책 | `cloud` | 아니오 | 네트워크 격리 모드(`cloud`·`lan_only`·`loopback_only`)를 설정하거나 강화한다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `CONSORSOFFICE_AUDIT_LOG_ENABLED` | 정책 | `false` | 아니오 | `1`/`true`일 때 메타데이터 전용 해시 체인 감사 로그 기록을 강제한다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `HTTPS_PROXY` | 정책 | 없음 | 아니오 | `CONSORSOFFICE_PROXY`와 정책 프록시가 없을 때 HTTPS 요청 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `https_proxy` | 정책 | 없음 | 아니오 | `HTTPS_PROXY`가 비었을 때 같은 HTTPS 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `HTTP_PROXY` | 정책 | 없음 | 아니오 | `CONSORSOFFICE_PROXY`와 정책 프록시가 없을 때 HTTP 요청 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `http_proxy` | 정책 | 없음 | 아니오 | `HTTP_PROXY`가 비었을 때 같은 HTTP 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `ALL_PROXY` | 정책 | 없음 | 아니오 | HTTP·HTTPS 전용 프록시가 없을 때 쓰는 공통 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `all_proxy` | 정책 | 없음 | 아니오 | `ALL_PROXY`가 비었을 때 같은 공통 프록시. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `NO_PROXY` | 정책 | 없음 | 아니오 | 프록시를 건너뛸 호스트 목록. 정책의 `network.noProxy`와 합친다. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `no_proxy` | 정책 | 없음 | 아니오 | `NO_PROXY`가 비었을 때 같은 우회 호스트 목록. | `crates/consorsoffice-desktop/src/enterprise_policy.rs` |
| `APPIMAGE` | Linux | 없음 | 아니오 | AppImage 실행 여부 판정. 있으면 AppImage 런타임 보정을 건다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `APPDIR` | Linux | 없음 | 아니오 | AppImage 마운트 루트 경로. 입력기 캐시와 GTK 경로 보정에 쓴다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `WAYLAND_DISPLAY` | Linux | 없음 | 아니오 | Wayland 세션 판정. 배포판별 WebKit 그래픽 대체 설정을 고를 때 쓴다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `XDG_SESSION_TYPE` | Linux | 없음 | 아니오 | 값이 `wayland`이면 Wayland 세션으로 판정한다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `GTK_IM_MODULE` | Linux | 없음 | 아니오 | 요청한 GTK 입력기 모듈. AppImage에서 맞는 캐시를 고를 때 읽는다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `XMODIFIERS` | Linux | 없음 | 아니오 | `@im=<모듈>`에서 X 입력기 모듈을 읽는다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `QT_IM_MODULE` | Linux | 없음 | 아니오 | `GTK_IM_MODULE`이 없을 때 보는 입력기 대체 값. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `SDL_IM_MODULE` | Linux | 없음 | 아니오 | `GTK_IM_MODULE`이 없을 때 보는 입력기 대체 값. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `INPUT_METHOD` | Linux | 없음 | 아니오 | `GTK_IM_MODULE`이 없을 때 보는 입력기 대체 값. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `GTK_IM_MODULE_FILE` | Linux | 없음 | 아니오 | 사용할 GTK 입력기 모듈 캐시 파일. 없으면 AppImage 안 캐시를 찾는다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `GTK_PATH` | Linux | 없음 | 아니오 | 호스트 캐시를 고를 때 기존 값 앞에 호스트 GTK 경로를 붙인다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `WEBKIT_DISABLE_DMABUF_RENDERER` | Linux | 없음 | 아니오 | 해당 배포판에서 값이 없으면 `1`을 채워 그래픽 대체 경로를 켠다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `WEBKIT_DISABLE_COMPOSITING_MODE` | Linux | 없음 | 아니오 | 해당 배포판에서 값이 없으면 `1`을 채워 합성 모드를 끈다. | `crates/consorsoffice-desktop/src/linux_runtime.rs` |
| `XDG_ACTIVATION_TOKEN` | Linux | 없음 | 아니오 | 단일 인스턴스에 넘기는 Wayland 활성화 토큰. | `crates/consorsoffice-desktop/src/single_instance/mod.rs` |
| `DESKTOP_STARTUP_ID` | Linux | 없음 | 아니오 | X11 시작 ID. `XDG_ACTIVATION_TOKEN` 다음 후보로 읽는다. | `crates/consorsoffice-desktop/src/single_instance/mod.rs` |
| `XDG_RUNTIME_DIR` | Linux | 없음 | 아니오 | Flatpak 밖에서 단일 인스턴스 잠금 파일을 둘 런타임 폴더. | `crates/consorsoffice-desktop/src/single_instance/unix.rs` |
| `LPDEST` | Linux | 없음 | 아니오 | CUPS 기본 프린터 후보. 없으면 `PRINTER`·`lpstat -d`를 본다. | `crates/consorsoffice-desktop/src/print_sources.rs` |
| `PRINTER` | Linux | 없음 | 아니오 | CUPS 기본 프린터 후보. `LPDEST` 다음에 읽는다. | `crates/consorsoffice-desktop/src/print_sources.rs` |
| `FLATPAK_ID` | Linux | 없음 | 아니오 | 값이 있으면 단일 인스턴스 잠금 경로를 Flatpak 규칙으로 고른다. | `crates/consorsoffice-desktop/src/single_instance/unix.rs` |
| `PATH` | 표준 | OS 기본값 | 아니오 | 실행 파일 탐색 경로. 보안 검사·git 탐색·테스트 하위 프로세스에서 읽는다. | `scripts/check-security-local.mjs`, `scripts/verify-rhwp-upstream.mjs` |
| `APPDATA` | 표준 | OS 제공 | 아니오 | Windows 설치기 스모크가 시작 메뉴 경로를 계산할 때 읽는다. | `scripts/smoke-windows-installer.ps1` |
| `LOCALAPPDATA` | 표준 | OS 제공 | 아니오 | Windows 설치기 스모크가 설치 폴더를 계산할 때 읽는다. | `scripts/smoke-windows-installer.ps1` |
| `SystemRoot` | 표준 | OS 제공 | 아니오 | Windows GUI 스모크가 `runas.exe` 경로를 만들 때 읽는다. | `scripts/run-windows-gui-smoke.ps1` |

## 빌드와 로컬 도구

| 변수 | 분류 | 기본값 | 필수 | 용도 | 소스 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `APPLE_SIGNING_IDENTITY` | 비밀 | 값 없음 | 조건부 | macOS 서명 신분. 없거나 `-`이면 ad-hoc 서명을 한다. Developer ID일 때만 서명 자격 증명이 필요하다. | `scripts/macos-signing.mjs`, `scripts/build-quicklook-macos.mjs` |
| `APPLE_CERTIFICATE` | 비밀 | 값 없음 | 조건부 | Developer ID 모드에서 임시 키체인에 넣을 base64 PKCS#12 인증서. | `scripts/macos-signing.mjs` |
| `APPLE_CERTIFICATE_PASSWORD` | 비밀 | 값 없음 | 조건부 | 인증서 PKCS#12 암호. | `scripts/macos-signing.mjs` |
| `APPLE_TEAM_ID` | 비밀 | 값 없음 | 조건부 | 10자 팀 식별자. | `scripts/macos-signing.mjs` |
| `APPLE_API_KEY` | 비밀 | 값 없음 | 조건부 | 공증 API 키의 PKCS#8 PEM 본문. | `scripts/macos-signing.mjs` |
| `APPLE_API_KEY_ID` | 비밀 | 값 없음 | 조건부 | 10자 공증 키 식별자. | `scripts/macos-signing.mjs` |
| `APPLE_API_ISSUER` | 비밀 | 값 없음 | 조건부 | 공증 키 발급자 UUID. | `scripts/macos-signing.mjs` |
| `APPLE_SIGNING_MODE` | 내부 | `ad-hoc` | 아니오 | 서명 준비 단계가 `GITHUB_ENV`에 남기는 모드. 워크플로가 공증 단계를 고를 때 읽는다. | `scripts/macos-signing.mjs`, `.github/workflows/release.yml` |
| `CONSORSOFFICE_NOTARY_KEY_PATH` | 내부 | 없음 | 아니오 | 서명 준비 단계가 만든 공증 키 파일 경로. | `scripts/macos-signing.mjs` |
| `CONSORSOFFICE_SIGNING_KEYCHAIN` | 내부 | 없음 | 아니오 | 서명 준비 단계가 만든 임시 키체인 경로. 정리 단계에서 지운다. | `scripts/macos-signing.mjs` |
| `CONSORSOFFICE_SIGNING_TEMP_DIR` | 내부 | 없음 | 아니오 | 인증서와 키를 두는 임시 폴더. 정리 단계에서 지운다. | `scripts/macos-signing.mjs` |
| `CONSORSOFFICE_SIGNING_PREVIOUS_KEYCHAINS` | 내부 | 없음 | 아니오 | 준비 전 키체인 목록 JSON. 정리 단계에서 복원한다. | `scripts/macos-signing.mjs` |
| `CARGO` | 빌드 | `cargo` | 아니오 | pre-push 게이트가 cargo 대신 실행할 실행 파일. | `scripts/check-prepush.mjs` |
| `MACOSX_DEPLOYMENT_TARGET` | 빌드 | `12.0` | 아니오 | Quick Look 확장 빌드와 시험의 최소 macOS 버전. | `scripts/quicklook-config.mjs`, `scripts/build-quicklook-macos.mjs` |
| `CONSORSOFFICE_QUICKLOOK_TARGETS` | 빌드 | 호스트 아키텍처 | 아니오 | Quick Look 빌드 대상 Rust target 목록을 쉼표로 직접 지정한다. | `scripts/quicklook-config.mjs` |
| `CONSORSOFFICE_VERSION` | 빌드 | `Cargo.toml` 워크스페이스 버전 | 아니오 | Quick Look 빌드가 쓸 앱 버전을 덮어쓴다. 릴리스 워크플로가 넘긴다. | `scripts/quicklook-config.mjs`, `.github/workflows/release.yml` |
| `EO_RHWP_CANDIDATE_UPSTREAM_DIR` | 빌드 | 없음 | 조건부 | 후보 rhwp 스튜디오 체크아웃의 절대 경로. 후보 번들 빌드에서만 필요하다. | `apps/hwp-studio/vite.candidate.config.ts` |
| `EO_RHWP_CANDIDATE_WASM_DIR` | 빌드 | 없음 | 조건부 | 후보 WASM 파일이 든 절대 경로. 후보 번들 빌드에서만 필요하다. | `apps/hwp-studio/vite.candidate.config.ts` |
| `EO_RHWP_CANDIDATE_OUT_DIR` | 빌드 | 없음 | 조건부 | 후보 번들을 내보낼 절대 경로. 후보 번들 빌드에서만 필요하다. | `apps/hwp-studio/vite.candidate.config.ts` |
| `EO_RHWP_CANDIDATE_VERSION` | 빌드 | 없음 | 조건부 | 후보 번들의 `x.y.z` 버전. 후보 번들 빌드에서만 필요하다. | `apps/hwp-studio/vite.candidate.config.ts` |
| `EO_COPILOT_BASE_URL` | 빌드 | 없음 | 아니오 | 미디어 캡처 모델 연결을 로컬 루프백 OpenAI 호환 서버로 돌린다. | `scripts/site-media/copilot-bridge.mjs` |
| `EO_COPILOT_MODEL` | 빌드 | 없음 | 조건부 | `EO_COPILOT_BASE_URL`을 쓸 때 필요한 모델 이름. | `scripts/site-media/copilot-bridge.mjs` |
| `EO_GEMINI_MODEL` | 빌드 | `gemini-3-flash-preview` | 아니오 | 미디어 캡처 모델 이름을 덮어쓴다. | `scripts/site-media/copilot-bridge.mjs` |
| `EO_GEMINI_REASONING_EFFORT` | 빌드 | 모델별 기본값 | 아니오 | 미디어 캡처 요청의 추론 강도. 허용 값은 `none`·`minimal`·`low`·`medium`·`high`·`xhigh`다. | `scripts/site-media/copilot-bridge.mjs` |
| `GEMINI_API_KEY` | 비밀 | 값 없음 | 조건부 | 미디어 캡처 모델 자격 증명 첫 후보. 환경 변수나 저장소 루트 `.env`에서 읽는다. | `scripts/site-media/copilot-bridge.mjs` |
| `GOOGLE_API_KEY` | 비밀 | 값 없음 | 조건부 | 미디어 캡처 모델 자격 증명 둘째 후보. | `scripts/site-media/copilot-bridge.mjs` |
| `GOOGLE_AI_API_KEY` | 비밀 | 값 없음 | 조건부 | 미디어 캡처 모델 자격 증명 셋째 후보. | `scripts/site-media/copilot-bridge.mjs` |
| `EO_FFMPEG` | 빌드 | `PATH` 또는 고정 경로의 `ffmpeg` | 아니오 | 미디어 캡처 인코더 `ffmpeg` 실행 파일. | `scripts/site-media/encode.mjs` |
| `EO_FFPROBE` | 빌드 | `PATH` 또는 고정 경로의 `ffprobe` | 아니오 | 미디어 캡처가 길이를 잴 때 쓰는 `ffprobe` 실행 파일. | `scripts/site-media/encode.mjs` |
| `EO_CWEBP` | 빌드 | `PATH` 또는 고정 경로의 `cwebp` | 아니오 | 스크린샷 WebP 인코더 실행 파일. | `scripts/site-media/encode.mjs` |
| `EO_MAGICK` | 빌드 | `PATH` 또는 고정 경로의 `magick` | 아니오 | 스크린샷 변환 도구 실행 파일. | `scripts/site-media/encode.mjs` |
| `CHROME_PATH` | 빌드 | 알려진 설치 경로 | 아니오 | HWP 편집기 하네스가 쓸 Chromium 계열 실행 파일의 절대 경로. | `scripts/hwp-studio-harness.mjs` |
| `CHROME` | 빌드 | 알려진 설치 경로 | 아니오 | HWP 왕복 CDP 시험이 쓸 브라우저 실행 파일. | `scripts/hwp-roundtrip-cdp.mjs` |
| `EO_CHROME` | 빌드 | 알려진 설치 경로 | 아니오 | `CHROME`보다 먼저 보는 HWP 왕복 CDP 브라우저 실행 파일. | `scripts/hwp-roundtrip-cdp.mjs` |
| `npm_execpath` | 빌드 | 없음 | 아니오 | npm이 넘기는 npm CLI 스크립트 경로. 편집기 번들 설치에 재사용한다. | `scripts/build-hwp-studio.mjs`, `scripts/rhwp-bump-check.mjs` |
| `npm_config_audit` | 빌드 | 없음 | 아니오 | 편집기 번들 설치에서 감사 호출을 끄려고 `false`로 넘긴다. | `scripts/build-hwp-studio.mjs` |
| `npm_config_fund` | 빌드 | 없음 | 아니오 | 편집기 번들 설치에서 후원 안내를 끄려고 `false`로 넘긴다. | `scripts/build-hwp-studio.mjs` |
| `LC_ALL` | 빌드 | 없음 | 아니오 | git 명령 출력과 메시지를 `C` 로케일로 고정한다. | `scripts/rhwp-bump-check.mjs` |
| `LANG` | 빌드 | 없음 | 아니오 | git 명령 로케일을 `C`로 맞춘다. | `scripts/rhwp-bump-check.mjs` |
| `GIT_EXECUTABLE` | 빌드 | 고정 설치 경로 | 아니오 | git 탐색에서 먼저 볼 절대 경로. | `scripts/verify-rhwp-upstream.mjs` |
| `SEMGREP_BIN` | 빌드 | `PATH` 또는 고정 경로 | 아니오 | 로컬 보안 검사가 쓸 정적 분석 실행 파일 경로. | `scripts/check-security-local.mjs` |
| `RETRY_BASE_DELAY_MS` | 빌드 | `15000ms` | 아니오 | 다운로드 실패 재시도의 첫 대기 시간(ms). 두 번째는 두 배다. | `scripts/retry-on-download-failure.mjs` |
| `PR_TITLE` | 빌드 | 없음 | 아니오 | 커밋 메시지 검사에서 스쿼시 제목으로 검사할 문자열. | `scripts/check-commit-messages.mjs` |
| `APPIMAGE_EXTRACT_AND_RUN` | 테스트 | 없음 | 아니오 | AppImage 스모크가 FUSE 없이 추출 실행하도록 `1`로 넘긴다. | `scripts/verify-linux-appimage-smoke.mjs` |

## 테스트와 측정

| 변수 | 분류 | 기본값 | 필수 | 용도 | 소스 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `EO_APP` | 테스트 | `target-193`·`target` 디버그 빌드 | 아니오 | WebKit DOM 하네스·Linux GUI 스모크·실제 브라우저 시험이 쓸 앱 바이너리. | `scripts/webkit-dom/support.mjs`, `scripts/linux-gui-smoke/wdio.conf.mjs` |
| `EO_AUDIT_ONLY` | 테스트 | 없음 | 아니오 | 라벨 간격 감사에서 쉼표로 고른 대화상자만 실행한다. | `scripts/audit-label-gap.mjs` |
| `EO_APP_PROCESS_NAME` | 테스트 | `ConsorsOffice` | 아니오 | Linux GUI 스모크가 남은 프로세스를 찾을 때 쓰는 이름. | `scripts/linux-gui-smoke/run.mjs` |
| `EO_PW_DIR` | 테스트 | 없음 | 조건부 | `playwright-core`를 설치한 디렉터리. WebKit DOM·벤치 실행에서 필요하다. | `scripts/webkit-dom/support.mjs`, `scripts/bench-ui-dom.mjs` |
| `EO_BROWSER` | 테스트 | `webkit` | 아니오 | 값이 `chromium`이면 WebKit 대신 Chromium으로 같은 단계를 돈다. | `scripts/webkit-dom/run.mjs`, `scripts/bench-ui-dom.mjs` |
| `EO_CHROMIUM` | 테스트 | 패키지 빌드 | 아니오 | `EO_BROWSER=chromium`일 때 쓸 실행 파일 경로. | `scripts/webkit-dom/run.mjs`, `scripts/bench-ui-dom.mjs` |
| `EO_ONLY` | 테스트 | 없음 | 아니오 | WebKit DOM 단계 일부만 실행한다. 허용 값은 `zoom`·`hwp`·`hwp-sort`·`cursorp2`·`gallery`·`pd489`·`pd490`·`pd492`·`pd493`·`pd494`·`pd495`·`pd498`·`pd560`·`ribbonhome2`·`phase3`·`phase4`·`phase5`·`phase6`·`prepush`다. | `scripts/webkit-dom/run.mjs` |
| `EO_SHARD` | 테스트 | 없음 | 아니오 | WebKit DOM 단계를 `i/N` 샤드로 나눈다. 1 이상 N 이하, N은 64 이하다. | `scripts/webkit-dom/run.mjs` |
| `EO_AUDIT_ONLY` | 테스트 | 없음 | 아니오 | 쉼표로 구분한 대화상자 ID 목록이 있으면 라벨-컨트롤 간격 감사를 그 대화상자만 실행한다. | `scripts/audit-label-gap.mjs` |
| `EO_UPDATE_CONTROL_GALLERY` | 테스트 | 없음 | 아니오 | 값이 `1`이면 컨트롤 갤러리 기준 PNG를 다시 만든다. | `scripts/webkit-dom/control-gallery.mjs` |
| `EO_SHOTS` | 테스트 | 없음 | 아니오 | 실제 브라우저 시험에서 화면 캡처를 저장할 폴더. | `scripts/test-webui-sheet-cf-real-chrome.mjs` |
| `EO_UI_DIR` | 테스트 | 저장소 UI 폴더 | 아니오 | 실제 브라우저 시험이 다른 UI 사본을 서빙하게 한다. | `scripts/test-webui-sheet-cf-real-chrome.mjs` |
| `EO_TAURI_DRIVER` | 테스트 | `~/.cargo/bin/tauri-driver` | 아니오 | Linux GUI 스모크가 쓸 `tauri-driver` 경로. | `scripts/linux-gui-smoke/wdio.conf.mjs` |
| `EO_SMOKE_WORKDIR` | 테스트 | 시스템 임시 폴더 | 아니오 | Linux GUI 스모크가 픽스처 사본과 실패 캡처를 둘 폴더. | `scripts/linux-gui-smoke/fixture.mjs` |
| `EO_SMOKE_LOG_DIR` | 테스트 | 시스템 임시 폴더 | 아니오 | Linux GUI 스모크의 stdout·stderr·요약 로그 폴더. | `scripts/linux-gui-smoke/run.mjs` |
| `EO_WINDOWS_GUI_SMOKE_LOWERED` | 테스트 | 없음 | 조건부 | Windows GUI 스모크가 제한 토큰 실행기에서 떴음을 확인하는 표식. 실행기가 `1`로 둔다. | `scripts/windows-gui-smoke.mjs`, `scripts/run-windows-gui-smoke.ps1` |
| `EO_WEBVIEW2_VERSION` | 테스트 | 없음 | 조건부 | Windows 드라이버 설치 스크립트가 워크플로 환경에 남기는 WebView2 버전. | `scripts/install-msedgedriver.ps1` |
| `TAURI_WEBVIEW_AUTOMATION` | 테스트 | 없음 | 조건부 | Linux GUI 스모크가 드라이버 자식에 `true`로 넘기는 WebView 자동화 플래그. | `scripts/linux-gui-smoke/wdio.conf.mjs` |
| `PLAYWRIGHT_BROWSERS_PATH` | 테스트 | 도구 기본값 | 아니오 | 실제 브라우저 시험이 쓸 브라우저 캐시 위치. | `.github/workflows/ci.yml` |
| `JSC_useWasmIPInt` | 테스트 | `false` | 아니오 | WebKit DOM 실행에서 Wasm IPInt를 끈다. 호출자가 준 값이 우선한다. | `scripts/webkit-dom/support.mjs` |
| `JSC_useOMGJIT` | 테스트 | `false` | 아니오 | WebKit DOM 실행에서 Wasm OMG 승격을 끈다. | `scripts/webkit-dom/support.mjs` |
| `JSC_useConcurrentJIT` | 테스트 | `false` | 아니오 | WebKit DOM 실행에서 동시 JIT 스레드를 끈다. | `scripts/webkit-dom/support.mjs` |
| `JSC_useWasmFastMemory` | 테스트 | `false` | 아니오 | WebKit DOM 실행에서 신호 기반 Wasm 메모리를 끈다. | `scripts/webkit-dom/support.mjs` |
| `BENCH_CACHE` | 테스트 | `/tmp` | 아니오 | WebUI 벤치 캐시 폴더의 상위 폴더. | `scripts/bench-webui.mjs`, `scripts/bench-webui-numfmt.mjs` |
| `BENCH_CDP_TIMEOUT_MS` | 테스트 | `120000ms` | 아니오 | WebUI 벤치 CDP 요청 제한 시간. | `scripts/bench-webui-support.mjs` |
| `BENCH_FORMULAS` | 테스트 | `100000` | 아니오 | 시트 그래프 메모리 벤치가 만들 수식 개수. | `crates/consorsoffice-sheet/src/recalc/tests_bench.rs` |
| `CONSORSOFFICE_BENCH_CASE` | 테스트 | 없음 | 조건부 | 벤치 케이스 이름. Rust 벤치 하네스 실행에 필요하다. | `crates/consorsoffice-app/src/perf_bench.rs`, `crates/consorsoffice-desktop/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_INPUT` | 테스트 | 없음 | 조건부 | 벤치 입력 문서나 SVG 폴더 경로. | `crates/consorsoffice-app/src/perf_bench.rs`, `crates/consorsoffice-desktop/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_REPEAT` | 테스트 | `1` | 아니오 | 한 프로세스에서 시간 측정 부분을 반복할 횟수. | `crates/consorsoffice-app/src/perf_bench.rs`, `crates/consorsoffice-desktop/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_SCALE` | 테스트 | `1` | 아니오 | 생성 입력의 문단·시트 행 수 배율. | `crates/consorsoffice-app/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_OUT` | 테스트 | 없음 | 조건부 | `bench_generate_inputs`가 만든 입력을 저장할 폴더. 실행에 필요하다. | `crates/consorsoffice-app/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_DUMP` | 테스트 | 없음 | 아니오 | `open` 벤치 응답을 바이트 비교용으로 저장할 파일. | `crates/consorsoffice-app/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_PDF_OUT` | 테스트 | 없음 | 아니오 | PDF 벤치 결과를 저장할 파일. | `crates/consorsoffice-desktop/src/perf_bench.rs` |
| `CONSORSOFFICE_BENCH_PDF_SETTINGS` | 테스트 | 빈 값 | 아니오 | PDF 벤치의 `rotation,watermark,stamp` 설정. | `crates/consorsoffice-desktop/src/perf_bench.rs` |
| `PROPTEST_CASES` | 테스트 | `256` | 아니오 | 속성 시험이 한 속성마다 돌릴 케이스 수. | `crates/consorsoffice-formats/tests/format_core/proptest_roundtrip.rs`, `crates/consorsoffice-sheet/tests/sheet_core/proptest_sheet_roundtrip.rs` |
| `CONSORSOFFICE_PREVIEW_DUMP` | 테스트 | 없음 | 아니오 | 미리보기·카드·PDF 카드 시험이 그림을 저장할 폴더. | `crates/consorsoffice-desktop/src/preview/card_tests.rs` |
| `CONSORSOFFICE_PREVIEW_PDFS` | 테스트 | 없음 | 아니오 | PDF 미리보기 시험이 돌릴 PDF 경로 목록. `:`으로 구분한다. | `crates/consorsoffice-desktop/tests/desktop/pdf_preview.rs` |
| `CONSORSOFFICE_PREVIEW_SAMPLES` | 테스트 | 없음 | 조건부 | 카드 시험이 쓸 실제 문서 폴더. 해당 무시 시험에 필요하다. | `crates/consorsoffice-desktop/src/preview/card_tests.rs` |
| `CONSORSOFFICE_PAGES_SAMPLE` | 테스트 | 없음 | 조건부 | 실제 `.pages` 표본 시험에 쓸 파일 경로. | `crates/consorsoffice-formats/tests/format_pages/pages_real_sample.rs` |
| `CONSORSOFFICE_PAGES_WRITE_SAMPLES` | 테스트 | 없음 | 조건부 | Pages 쓰기 표본을 저장할 폴더. | `crates/consorsoffice-formats/tests/format_pages/pages_write.rs` |
| `CONSORSOFFICE_THUMBNAIL_SVG_DIR` | 테스트 | 없음 | 조건부 | 첫 쪽 SVG 표본으로 썸네일을 재는 시험에 쓸 폴더. | `crates/consorsoffice-desktop/src/save_thumbnail_tests.rs` |
| `EO_DUMP_DIR` | 테스트 | 없음 | 아니오 | ZIP DEFLATE 상호운용 표본을 덤프할 폴더. | `crates/consorsoffice-formats/tests/format_core/zip_deflate_outputs.rs` |
| `EO_XLS_COLOR_SAMPLE` | 테스트 | 없음 | 아니오 | 색상 XLS 표본을 저장할 경로. | `crates/consorsoffice-formats/tests/format_sheet/xls_colors.rs` |
| `EO_XLS_COLOR_READ` | 테스트 | 없음 | 아니오 | 색상 판독 시험이 읽을 XLS 경로. | `crates/consorsoffice-formats/tests/format_sheet/xls_colors.rs` |

## CI 워크플로

| 변수 | 분류 | 기본값 | 필수 | 용도 | 소스 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ALLOW_SAME_COMMIT` | CI | `false` | 아니오 | 업스트림 탐색 입력. 고정 커밋과 같아도 기준 검사를 돌린다. | `.github/workflows/rhwp-upstream-check.yml` |
| `ARCHS` | CI | 행렬 값 | 아니오 | macOS 릴리스 빌드의 아키텍처 목록. | `.github/workflows/release.yml` |
| `BASE_SHA` | CI | 이벤트 base | 아니오 | 영향 범위와 커밋 검사의 기준 커밋. | `.github/workflows/ci.yml`, `scripts/ci-select-scope.mjs` |
| `BUNDLE_CHECKED` | CI | 단계 결과 | 아니오 | 후보 번들 단계 성공 여부를 잡 사이에 넘긴다. | `.github/workflows/rhwp-upstream-check.yml` |
| `CANDIDATE_DIR` | CI | 탐색 결과 | 아니오 | 후보 체크아웃 폴더 경로. | `.github/workflows/rhwp-upstream-check.yml` |
| `CANDIDATE_TOOLCHAIN` | CI | 탐색 결과 | 아니오 | 후보가 요구하는 Rust 툴체인 버전. | `.github/workflows/rhwp-upstream-check.yml` |
| `CANDIDATE_VERSION` | CI | 탐색 결과 | 아니오 | 후보 rhwp 버전. | `.github/workflows/rhwp-upstream-check.yml` |
| `CARGO_AUDIT_VERSION` | CI | `0.23.0` | 아니오 | 감사 도구 고정 버전과 캐시 키. | `.github/workflows/dependency-audit.yml` |
| `CARGO_NET_RETRY` | CI | `10` | 아니오 | Cargo 네트워크 재시도 횟수. | `.github/workflows/ci.yml` |
| `CARGO_PROFILE_DEV_DEBUG` | CI | `0` | 아니오 | 개발 프로필 디버그 정보를 꺼 빌드 산출물을 줄인다. | `.github/workflows/ci.yml` |
| `CARGO_PROFILE_TEST_DEBUG` | CI | `0` | 아니오 | 시험 프로필 디버그 정보를 끈다. | `.github/workflows/ci.yml` |
| `CARGO_PROFILE_RELEASE_LTO` | CI | `off` | 아니오 | 릴리스 LTO 설정. 빠른 CI 빌드에서는 끈다. | `.github/workflows/ci-full.yml`, `.github/workflows/linux-gui-smoke.yml` |
| `CARGO_PROFILE_RELEASE_CODEGEN_UNITS` | CI | `16` | 아니오 | 릴리스 코드 생성 단위 수. | `.github/workflows/ci-full.yml`, `.github/workflows/linux-gui-smoke.yml` |
| `CARGO_TERM_COLOR` | CI | `always` | 아니오 | Cargo 출력 색을 켠다. | `.github/workflows/ci.yml` |
| `DRAFT` | CI | 해석 결과 | 아니오 | 릴리스 초안 여부. | `.github/workflows/release.yml` |
| `EVENT_NAME` | CI | `GITHUB_EVENT_NAME` | 아니오 | 영향 범위 계산에 넘기는 이벤트 이름. | `.github/workflows/ci.yml`, `scripts/ci-select-scope.mjs` |
| `EVENT_TAG` | CI | 릴리스 이벤트 태그 | 아니오 | 공개 릴리스 자산 스모크가 확인할 태그. | `.github/workflows/release-artifact-smoke.yml` |
| `EXPECTED_SHA` | CI | 입력값 | 아니오 | 체크아웃 커밋이 릴리스 트리거 SHA와 같은지 확인한다. | `.github/actions/assert-sha/action.yml` |
| `GITHUB_ENV` | CI | 러너 제공 | 아니오 | 뒤 단계에 환경 변수를 넘기는 파일 경로. | `scripts/macos-signing.mjs`, `.github/workflows/release.yml` |
| `GITHUB_EVENT_NAME` | CI | 러너 제공 | 아니오 | 워크플로 이벤트 이름. 범위 계산과 릴리스 분기에 쓴다. | `scripts/ci-select-scope.mjs`, `scripts/release-assets.mjs` |
| `GITHUB_OUTPUT` | CI | 러너 제공 | 아니오 | 단계 출력을 넘기는 파일 경로. | `.github/workflows/ci.yml` |
| `GITHUB_PATH` | CI | 러너 제공 | 아니오 | 뒤 단계 실행 파일 경로를 더하는 파일 경로. | `.github/actions/install-nextest/action.yml` |
| `GITHUB_REF` | CI | 러너 제공 | 아니오 | 브랜치·태그 ref. 배포·릴리스 분기에 쓴다. | `.github/workflows/release.yml` |
| `GITHUB_REF_NAME` | CI | 러너 제공 | 아니오 | 태그 푸시에서 버전을 꺼낼 때 쓴다. | `.github/workflows/release.yml` |
| `GITHUB_REF_TYPE` | CI | 러너 제공 | 아니오 | 태그 푸시와 수동 실행을 구분한다. | `.github/workflows/release.yml` |
| `GITHUB_REPOSITORY` | CI | 러너 제공 | 아니오 | 자산 조회·알림·보고서가 쓰는 저장소 이름. | `scripts/latest-guard.mjs`, `scripts/release-artifact-smoke.mjs` |
| `GITHUB_RUN_ID` | CI | 러너 제공 | 아니오 | 실행 시간 보고서가 조회할 실행 번호. | `scripts/release-timing-report.mjs` |
| `GITHUB_SERVER_URL` | CI | `https://github.com` | 아니오 | 야간 실패 알림 명령의 서버 주소. | `scripts/ci-full-alert.mjs` |
| `GITHUB_SHA` | CI | 러너 제공 | 아니오 | 범위 계산과 알림에 쓰는 커밋 SHA. | `scripts/ci-select-scope.mjs`, `scripts/ci-full-alert.mjs` |
| `GITHUB_STEP_SUMMARY` | CI | 러너 제공 | 아니오 | 단계 요약을 append할 파일 경로. | `scripts/ci-select-scope.mjs`, `scripts/ci-full-alert.mjs` |
| `GITHUB_WORKFLOW` | CI | 러너 제공 | 아니오 | 실패 알림 본문에 적을 워크플로 이름. | `scripts/ci-full-alert.mjs` |
| `GITHUB_WORKSPACE` | CI | 러너 제공 | 아니오 | 체크아웃 작업 폴더. | `.github/workflows/ci-full.yml` |
| `HEAD_SHA` | CI | 이벤트 head | 아니오 | 영향 범위와 커밋 검사의 끝 커밋. | `.github/workflows/ci.yml`, `scripts/ci-select-scope.mjs` |
| `INPUT_DRAFT` | CI | 수동 입력 | 아니오 | 수동 릴리스의 초안 입력. 태그 푸시는 별도 규칙을 쓴다. | `.github/workflows/release.yml` |
| `INPUT_PUBLISH` | CI | `true` | 아니오 | 수동 릴리스의 발행 입력. | `.github/workflows/release.yml` |
| `INPUT_TAG` | CI | 빈 값 | 아니오 | 공개 릴리스 자산 스모크의 수동 태그 입력. | `.github/workflows/release-artifact-smoke.yml` |
| `INPUT_VERSION` | CI | `0.1.0` | 아니오 | 수동 릴리스 버전 입력. | `.github/workflows/release.yml` |
| `JOB_STATUS` | CI | 잡 상태 | 아니오 | Linux GUI 스모크 요약 단계에 잡 결과를 넘긴다. | `.github/workflows/linux-gui-smoke.yml` |
| `LINUX_ASSET` | CI | 해석 결과 | 아니오 | 확인할 Linux 릴리스 자산 이름. | `.github/workflows/release-artifact-smoke.yml` |
| `MATRIX_SHARD` | CI | 행렬 값 | 아니오 | 전체 노드 시험 샤드 번호. | `.github/workflows/ci-full.yml` |
| `MSEDGEDRIVER_PATH` | CI | 설치 결과 | 아니오 | Windows GUI 스모크가 쓸 드라이버 경로. 설치 스크립트가 남긴다. | `scripts/install-msedgedriver.ps1`, `.github/workflows/ci-full.yml` |
| `NEEDS_JSON` | CI | 선행 잡 JSON | 아니오 | 야간 실패 알림이 어느 잡이 실패했는지 읽는다. | `.github/workflows/ci-full.yml`, `scripts/ci-full-alert.mjs` |
| `npm_config_fetch_retries` | CI | `10` | 아니오 | npm 네트워크 재시도 횟수. | `.github/workflows/ci.yml` |
| `PINNED_TOOLCHAIN` | CI | 툴체인 버전 | 아니오 | 고정 Rust 툴체인 버전. 후보 툴체인과 비교한다. | `.github/workflows/rhwp-upstream-check.yml` |
| `PLATFORM` | CI | 행렬 값 | 아니오 | 릴리스 빌드 플랫폼 이름. | `.github/workflows/release.yml` |
| `PLAYWRIGHT_VERSION` | CI | `1.56.1` | 아니오 | 브라우저 구동 패키지 고정 버전과 캐시 키. | `.github/workflows/ci.yml` |
| `PR_BASE_SHA` | CI | PR base SHA | 아니오 | PR 영향 범위의 기준 커밋. | `.github/workflows/ci-full.yml` |
| `PUSH_BEFORE` | CI | push 이전 SHA | 아니오 | push 영향 범위의 기준 커밋. | `.github/workflows/ci-full.yml` |
| `REF_TYPE` | CI | 러너 제공 | 아니오 | 범위 계산 스크립트에 넘기는 ref 종류. | `.github/workflows/ci-full.yml` |
| `REPO` | CI | 저장소 이름 | 아니오 | 자산 조회·다운로드 명령이 쓸 저장소 이름. | `.github/workflows/release-artifact-smoke.yml` |
| `RUNNER_ARCH` | CI | 러너 제공 | 아니오 | 설치 도구 캐시 키의 아키텍처. | `.github/actions/install-nextest/action.yml` |
| `RUNNER_OS` | CI | 러너 제공 | 아니오 | 설치 도구 캐시 키의 운영체제. | `.github/actions/install-nextest/action.yml` |
| `RUNNER_TEMP` | CI | 러너 제공 | 아니오 | 임시 작업 폴더의 상위 경로. | `scripts/verify-linux-bundles.mjs` |
| `RUSTUP_TOOLCHAIN` | CI | 고정 버전 | 아니오 | setup-rust가 뒤 단계에 넘기는 툴체인 버전. | `.github/actions/setup-rust/action.yml` |
| `FUZZ_SECONDS` | CI | `60` | 아니오 | 검증한 fuzz 대상별 libFuzzer 제한 시간(초). | `.github/workflows/fuzz-smoke.yml` |
| `SEED_DIRS` | CI | 행렬 값 | 아니오 | fuzz 대상에 복사할 시드 폴더 목록. | `.github/workflows/fuzz-smoke.yml` |
| `SEMGREP_VERSION` | CI | `1.187.0` | 아니오 | 정적 분석 도구 고정 버전. | `.github/workflows/security.yml` |
| `SHARD_SPEC` | CI | 샤드 행렬 값 | 아니오 | 영향 범위 샤드 실행에 넘기는 `i/N` 값. | `.github/workflows/ci.yml`, `scripts/ci-select-scope.mjs` |
| `SMOKE_APP` | CI | 추출 경로 | 아니오 | macOS Intel 릴리스 스모크가 실행할 앱 경로. | `.github/workflows/release.yml` |
| `TAG` | CI | 해석 결과 | 아니오 | 릴리스·자산 스모크가 다룰 태그. | `.github/workflows/release-artifact-smoke.yml`, `.github/workflows/release.yml` |
| `TAG_VERSION` | CI | 메타 출력 | 아니오 | 릴리스 태그를 만든 버전. | `.github/workflows/release.yml` |
| `TARGET` | CI | 행렬 값 | 아니오 | 빌드 대상·fuzz 대상 이름. | `.github/workflows/release.yml`, `.github/workflows/fuzz-smoke.yml` |
| `TARGETS` | CI | 입력값 | 아니오 | setup-rust가 설치할 Rust target 목록. | `.github/actions/setup-rust/action.yml` |
| `TARGET_REF` | CI | `auto` | 아니오 | 업스트림 탐색 입력 ref. | `.github/workflows/rhwp-upstream-check.yml` |
| `TARGET_SHA` | CI | 커밋 SHA | 아니오 | 릴리스 자산 보고서가 기록할 커밋. | `.github/workflows/release.yml` |
| `TAURI_DRIVER_VERSION` | CI | `2.2.0` | 아니오 | Linux GUI 스모크용 드라이버 고정 버전. | `.github/workflows/linux-gui-smoke.yml` |
| `TAURI_SIGNING_PRIVATE_KEY` | 비밀 | 값 없음 | 조건부 | 업데이터 패키지 서명 비밀 키. 릴리스 빌드마다 필요하다. | `.github/workflows/release.yml` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 비밀 | 값 없음 | 조건부 | 업데이터 서명 키 암호. 릴리스 빌드마다 필요하다. | `.github/workflows/release.yml` |
| `VERSION` | CI | 해석 결과 | 아니오 | 릴리스·자산 스모크가 확인할 버전. | `.github/workflows/release-artifact-smoke.yml` |
| `WASM_BUILT` | CI | 단계 결과 | 아니오 | 후보 WASM 빌드 성공 여부. | `.github/workflows/rhwp-upstream-check.yml` |
| `WASM_PACK_VERSION` | CI | 탐색 결과 | 아니오 | 후보 빌드가 요구하는 `wasm-pack` 버전. | `.github/workflows/rhwp-upstream-check.yml` |
| `WDIO_VERSION` | CI | `10.2.0` | 아니오 | Linux GUI 스모크용 드라이버 패키지 고정 버전. | `.github/workflows/linux-gui-smoke.yml` |
| `WEBKIT_EXIT` | CI | 단계 출력 | 아니오 | 후보 HWP WebKit 시험의 종료 코드. | `.github/workflows/rhwp-upstream-check.yml` |
| `WINDOWS_ASSET` | CI | 해석 결과 | 아니오 | 확인할 Windows 릴리스 자산 이름. | `.github/workflows/release-artifact-smoke.yml` |
| `CI_ALERT_WEBHOOK_URL` | 비밀 | 값 없음 | 아니오 | 야간 전체 게이트 실패 알림을 보낼 웹훅 주소. | `scripts/ci-full-alert.mjs` |
| `GH_TOKEN` | 비밀 | 값 없음 | 조건부 | 공개 릴리스 조회·자산 스모크·알림에 쓰는 토큰. 없으면 `GITHUB_TOKEN`을 본다. | `scripts/latest-guard.mjs`, `scripts/release-artifact-smoke.mjs` |
| `GITHUB_TOKEN` | 비밀 | 값 없음 | 조건부 | 워크플로가 넘기는 토큰. 있으면 `GH_TOKEN` 대체로 쓴다. | `scripts/latest-guard.mjs`, `scripts/post-release-check.mjs` |
| `SONAR_TOKEN` | 비밀 | 값 없음 | 아니오 | 정적 분석 보고서 업로드 단계가 쓸 토큰. | `.github/workflows/ci-full.yml` |

## 비밀 변수 이름

비밀값은 저장소에 두지 않는다. 로컬에서는 `.env.example`을 `.env`로 복사해 이름만 맞추고 값을 채운다. CI에서는 같은 이름을 호스팅 CI 비밀로 넘긴다. 토큰 값이나 키 내용을 로그·보고서·커밋에 남기지 않는다. `.env.example`의 모든 값은 비어 있고 `scripts/test-env-vars-contract.mjs`가 이름과 빈 값을 검사한다.
