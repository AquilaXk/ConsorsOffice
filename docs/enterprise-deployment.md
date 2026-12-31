# ConsorsOffice 기관·기업 배포 가이드 (Enterprise & Public-Sector Deployment)

이 문서는 공공기관 및 기업 망분리(Air-Gap) 환경에서 ConsorsOffice 데스크톱 앱을 표준 배포(MSI/NSIS, MDM, Linux 패키지), 관리자 보호 정책, 공급망 검증(SBOM·SLSA 출처 증명), 코드 서명, 접근성 기준으로 운영하는 절차를 정의한다. 기본 배포 구성(`crates/consorsoffice-desktop/tauri.conf.json`)은 변경하지 않고 오버레이 구성과 OS 보호 정책 파일을 통해 기관 요구사항을 적용한다.

---

## 1. Windows 기관용 설치 프로그램 빌드 (`perMachine` MSI/NSIS + 오프라인 WebView2)

기본 릴리스는 일반 사용자를 위한 `currentUser` NSIS 설치 프로그램을 생성한다. 기관 공용 단말·GPO·MDM 배포에는 전용 오버레이 구성 파일 `crates/consorsoffice-desktop/tauri.enterprise.windows.json`을 `--config` 인자로 덧씌워 시스템 전역(`perMachine`) MSI 및 NSIS 설치 프로그램을 빌드한다.

### 1.1 오버레이 빌드 명령

```powershell
# 저장소 루트에서 고정 Tauri CLI를 설치한 뒤 오버레이 구성으로 빌드
npm ci --ignore-scripts --prefix scripts/tauri-cli
npm --prefix scripts/tauri-cli exec -- tauri build `
  --ci `
  --config crates/consorsoffice-desktop/tauri.enterprise.windows.json `
  -- --locked
```

`crates/consorsoffice-desktop/tauri.enterprise.windows.json`이 덮어쓰는 항목:

| 설정 키 | 값 | 용도 |
| --- | --- | --- |
| `bundle.targets` | `["msi", "nsis"]` | GPO용 WiX MSI(`.msi`)와 무인 설치용 NSIS(`.exe`) 동시 생성 |
| `bundle.windows.nsis.installMode` | `"perMachine"` | `C:\Program Files\ConsorsOffice` 전역 설치 및 `HKLM` 등록 |
| `bundle.windows.wix.language` | `["ko-KR", "en-US"]` | 한국어·영어 MSI 로컬라이징 테이블 포함 |
| `bundle.windows.webviewInstallMode` | `{ "type": "offlineInstaller", "silent": true }` | 인터넷 연결 없이 WebView2 런타임 무인 설치 |

### 1.2 오프라인 WebView2 런타임 옵션 (`offlineInstaller` vs `fixedRuntime`)

Tauri v2(`tauri-utils` 스키마, `deny_unknown_fields`)는 망분리 단말용 WebView2 패키징으로 두 가지 모드를 제공한다.

1. **`offlineInstaller` (권장 기본 오버레이)**:
   ```json
   "webviewInstallMode": { "type": "offlineInstaller", "silent": true }
   ```
   빌드 시 공식 Evergreen Standalone Installer를 설치 프로그램에 내장하고, 대상 PC에 WebView2가 없으면 인터넷 연결 없이 무인 설치한다. `offlineInstaller` 모드는 `type`과 `silent` 필드만 허용한다.
2. **`fixedRuntime` (내부 고정 버전 런타임 동봉이 필요한 경우)**:
   ```json
   "webviewInstallMode": { "type": "fixedRuntime", "path": "./webview2-fixed-runtime-x64" }
   ```
   특정 버전의 WebView2 고정 런타임 압축 해제 폴더를 앱 디렉터리에 함께 묶는다. 이 모드를 사용하면 런타임 보안 패치 주기를 기관 관리자가 직접 관리해야 한다.

### 1.3 GPO / MDM 무인 배포 및 제거

```powershell
# MSI 전역 무인 설치 (관리자 권한 / GPO 소프트웨어 배포)
msiexec /i ConsorsOffice_0.4.5_x64_ko-KR.msi /qn /norestart ALLUSERS=1

# MSI 무인 제거
msiexec /x ConsorsOffice_0.4.5_x64_ko-KR.msi /qn /norestart

# perMachine NSIS 무인 설치 및 제거
.\ConsorsOffice_0.4.5_x64-setup.exe /S
"C:\Program Files\ConsorsOffice\uninstall.exe" /S
```

---

## 2. OS 관리자 보호 정책 파일 배포 (`enterprise-policy.json`)

ConsorsOffice는 OS별 관리자 쓰기 전용 경로에 배치된 `enterprise-policy.json`을 우선 적용하며, 일반 사용자 계정은 해당 정책을 우회할 수 없다.

### 2.1 플랫폼별 정책 경로 및 권장 ACL

| OS | 정책 파일 경로 | 권장 파일 권한 |
| --- | --- | --- |
| Windows | `%ProgramData%\ConsorsOffice\enterprise-policy.json` | `SYSTEM`·`Administrators` 전체 제어, `Users` 읽기 전용 |
| macOS | `/Library/Application Support/ConsorsOffice/enterprise-policy.json` | `root:wheel`, `0644` (`chmod 644`) |
| Linux | `/etc/consorsoffice/enterprise-policy.json` | `root:root`, `0644` (`chmod 644`) |

```powershell
# Windows ACL 잠금 예시 (관리자 PowerShell)
New-Item -ItemType Directory -Force -Path "$env:ProgramData\ConsorsOffice" | Out-Null
icacls "$env:ProgramData\ConsorsOffice\enterprise-policy.json" /inheritance:r /grant:r "SYSTEM:(F)" "Administrators:(F)" "Users:(R)"
```

```bash
# macOS / Linux 권한 잠금 예시
sudo install -d -m 0755 "/Library/Application Support/ConsorsOffice" # macOS
sudo install -m 0644 enterprise-policy.json "/Library/Application Support/ConsorsOffice/enterprise-policy.json"

sudo install -d -m 0755 /etc/consorsoffice # Linux
sudo install -m 0644 enterprise-policy.json /etc/consorsoffice/enterprise-policy.json
```

### 2.2 망분리(`networkMode`)·업데이트 제어 정책 예시

```json
{
  "networkMode": "loopback_only",
  "allowUpdates": false,
  "updateMirrorUrl": null,
  "auditLogEnabled": true
}
```

| 정책 키 | 허용 값 | 설명 |
| --- | --- | --- |
| `networkMode` | `"loopback_only"`, `"lan_only"`, `"standard"` | `loopback_only`는 루프백(`127.0.0.1`/`::1`) 외 모든 아웃바운드 통신 차단(완전 망분리). `lan_only`는 사설 대역(`RFC 1918`·내부 미러·사내 엔드포인트)만 허용 |
| `allowUpdates` | `true` / `false` | `false` 설정 시 자동 업데이트 확인(`update_check`)과 설치 프롬프트 완전 비활성화 |
| `updateMirrorUrl` | 내부 HTTPS URL 또는 `null` | 사내 업데이트 서버 운영 시 `latest.json` 미러 주소 지정(서명 검증 공개키는 빌드 서명 키와 일치해야 함) |
| `auditLogEnabled` | `true` / `false` | 로컬 감사 이벤트 기록 활성화 여부 |

---

## 3. 감사 로그 확인 및 검증

ConsorsOffice 진단·감사 로그는 민감 문서 본문을 기록하지 않고 파일 이벤트·정책 적용·보안 차단 사유만 기록한다(세부 로깅 경계는 [logging.md](logging.md) 참고).

1. **정책 로드 확인**: 앱 기동 로그에서 OS 보호 정책 경로 인식 여부(`networkMode`, `allowUpdates`)를 점검한다.
2. **망분리 차단 검증**: `networkMode: "loopback_only"` 적용 상태에서 외부 URL 요청 및 업데이트 조회가 차단되고 실패가 Fail-Closed로 기록되는지 확인한다.
3. **무결성·보존 관리**: 기관 SIEM/로그 수집 에이전트가 단말 로그 디렉터리에서 JSON/텍스트 이벤트를 주기 수집하도록 구성하고, 일반 사용자의 로그 삭제를 막기 위해 전용 보존 정책을 병행한다.

---

## 4. 공급망 보안: CycloneDX 1.5 SBOM 및 빌드 출처 증명

### 4.1 결정론적 CycloneDX 1.5 SBOM 생성

외부 패키지 없이 Node.js 내장 모듈만으로 결정론적 CycloneDX 1.5 JSON SBOM을 생성할 수 있다. 입력 파일 크기 상한과 무결성 검증에 Fail-Closed로 동작한다.

```bash
# 파일로 저장
node scripts/generate-sbom.mjs --output sbom.cdx.json

# 표준 출력으로 출력
node scripts/generate-sbom.mjs
```

수집 범위:
- `Cargo.toml` / `Cargo.lock` (Rust 워크스페이스 버전 및 전체 의존 크레이트·SHA-256 체크섬)
- `apps/hwp-studio/package-lock.json` (편집기 빌드 npm 의존성·SRI 해시·라이선스)
- `assets/fonts/fonts.json` (번들 한국어 글꼴 20종·SIL OFL 1.1·SHA-256 체크섬)
- `crates/consorsoffice-app/ui/vendor/` (벤더 UI 라이브러리 `PROVENANCE.json`·해시·라이선스)

릴리스 워크플로(`.github/workflows/release.yml`)의 `prepare` 잡은 매 릴리스마다 `sbom.cdx.json`을 생성해 Actions 아티팩트 `consorsoffice-sbom-cdx`로 보관한다.

### 4.2 SLSA 빌드 출처 증명(Build Provenance Attestation) 검증

릴리스 워크플로는 macOS(`.dmg`, `.app.tar.gz`), Windows(`ConsorsOffice-windows-x64-setup.exe`), Linux(`.AppImage`, `.deb`, `.rpm`) 배포 패키지에 대해 `actions/attest-build-provenance`로 출처 증명을 발급한다. 기관 반입 검수 시 `SHA256SUMS.txt` 대조와 함께 아래 명령으로 출처를 검증할 수 있다.

```bash
# 체크섬 검증
sha256sum -c SHA256SUMS.txt

# GitHub CLI 기반 SLSA 빌드 출처 증명 검증
gh attestation verify ConsorsOffice-windows-x64-setup.exe --repo AquilaXk/ConsorsOffice
gh attestation verify ConsorsOffice-macos-arm64.dmg --repo AquilaXk/ConsorsOffice
gh attestation verify ConsorsOffice-linux-x64.deb --repo AquilaXk/ConsorsOffice
```

---

## 5. 코드 서명 인증서 프로비저닝

기관 내부 배포판 또는 자체 재빌드 패키지를 서명할 때는 OS별 코드 서명 시크릿을 분리 관리한다(환경 변수 계약은 [environment-variables.md](environment-variables.md) 참고).

### 5.1 macOS Developer ID 서명 및 공증

| 시크릿 / 환경 변수 | 용도 |
| --- | --- |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: ...` 서명 신원 |
| `APPLE_CERTIFICATE` / `APPLE_CERTIFICATE_PASSWORD` | Base64 인코딩된 `.p12` 인증서 및 암호 |
| `APPLE_TEAM_ID` | Apple Developer 팀 식별자 |
| `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` | 공증(Notarization)용 API 키 정보 |

서명·공증 완료 후 `scripts/verify-macos-bundle.mjs`로 코드 서명·공증 티켓 스테이플링·Gatekeeper 통과 여부를 검증한다.

### 5.2 Windows Authenticode 서명 및 타임스탬프 검증

기관 자체 코드 서명 인증서(EV/OV 또는 사내 PKI)로 실행 파일과 설치 프로그램을 서명할 때는 RFC 3161 타임스탬프 서버를 함께 지정해 인증서 만료 이후에도 서명이 유효하도록 유지한다. 서명 완료 후 `scripts/verify-windows-signing.ps1`로 서명 상태(`Valid`), 서명자 인증서, 타임스탬프 인증서를 일괄 검증한다.

---

## 6. 접근성 기준 (Windows 고대비 모드·WCAG 2.2 AA / KWCAG 2.2)

ConsorsOffice WebUI는 Windows 고대비 테마(`@media (forced-colors: active)`)와 높은 대비 선호(`@media (prefers-contrast: more)`)를 기본 지원한다.

- **포커스 표시기**: 고대비 모드에서 그림자 기반 표시 대신 `Highlight` 시스템 색 기반 외곽선(`outline`)을 강제한다.
- **컨트롤 경계·상태**: 단추·메뉴·대화상자·탭·입력 칸에 CSS 시스템 색(`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, `GrayText`, `LinkText`, `SelectedItem`, `SelectedItemText`)을 적용해 테두리·선택·비활성 상태가 사라지지 않는다.
- **아이콘·쉐브론 가시성**: 마스크 기반 화살표(`.eo-chevron`)와 SVG 아이콘(`.eo-icon`)이 고대비 배경에서도 `currentColor`로 선명하게 유지된다.
- **키보드 단독 조작**: 모든 메뉴·도구줄·대화상자는 `Tab` / `Shift+Tab` / 화살표 / `Escape`로 조작할 수 있으며 단축키 목록은 [keyboard-shortcuts.md](keyboard-shortcuts.md)에 정리되어 있다.
