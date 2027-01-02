# 개발 문서

사용자 안내(내려받기, 설치 유의사항)는 [README](../README.md)에 있습니다. 이 문서는 개발 환경, 빌드·검증 명령, 오픈소스 이식 규칙, 플랫폼별 동작을 모읍니다. 구조는 [architecture.md](architecture.md), 포맷별 범위와 상한은 [format-support.md](format-support.md), 오류 처리 계약은 [error-handling.md](error-handling.md), 맞춤법·교정 경계는 [spellcheck.md](spellcheck.md), 측정값은 [performance.md](performance.md), 환경 변수는 [environment-variables.md](environment-variables.md), 결정 이력은 [policy-decisions.md](policy-decisions.md), 단축키는 [keyboard-shortcuts.md](keyboard-shortcuts.md), 로그·진단 채널과 민감 정보 경계는 [logging.md](logging.md)에 있습니다.

---

## 핵심 특징

- **macOS·Windows·Linux 단일 코드베이스**: Rust 엔진(`crates/`), WebUI(`crates/consorsoffice-app/ui/`), Tauri v2 데스크톱 셸(`crates/consorsoffice-desktop`, macOS는 WKWebView·Windows는 WebView2·Linux는 WebKitGTK). 문서마다 개별 창으로 열리고 시작 창에서 새 문서·최근 문서·열기를 고릅니다. 단일 인스턴스, 외부 변경 감지가 있는 제자리 원자적 저장, 파일 연결은 Rust가 처리하며 WebView는 파일 경로를 받지 않습니다.
- **한글(HWP/HWPX) 편집기**: 순수 Rust `rhwp` 네이티브 엔진(`0.9.3`, MIT, `Cargo.lock` 고정)을 `hwp_session` IPC와 불투명 출처 샌드박스 iframe(`allow-scripts allow-modals`, `allow-same-origin` 없음, WASM 0개) 편집기(`apps/hwp-studio`)로 연결해 HWP/HWPX 열기, 저장 전 검증, 수정 상태, IndexedDB 자동 저장, 쪽 번호 매기기·구역 나누기·미리 보기를 지원하고, 셸이 파일 메뉴·macOS 네이티브 메뉴·테마·상태 표시줄을 맡습니다(`PD-396`, `PD-957`, `PD-1095`).
- **읽기·쓰기 20종 + Pages(읽기·실험적 쓰기)**:
  - ZIP 컨테이너(`ZipArchiveCodec`, `ZipSecurityGuard`): `OoxmlCodec`(`.docx`, `.xlsx`, `.pptx`, `.ppsx`), `OdfCodec`(`.odt`, `.ods`, `.odp`), `HwpxCodec`(`.hwpx`, `.hwtx`).
  - OLE2 복합 파일(`Ole2ContainerCodec`, `Ole2SecurityGuard`): `Hwp5Codec`(`.hwp`, `.hwt`), 실제 MS-DOC·MS-PPT 구조와 BIFF8 `.xls`를 쓰는 `LegacyOle2Codec`.
  - `PdfSerializer`(ISO 32000), `CsvCodec`(RFC 4180 `.csv`/`.tsv`), `CommonMarkCodec`(`.md`), `RtfCodec`(`.rtf`), UTF-8 `.txt`.
  - Pages(`.pages`, IWA + Snappy 변형 + protobuf 자체 디코더)는 보기·변환 원본으로 여는 동시에 실험적 쓰기(`pages_write`, `PD-162`·`PD-246`·`PD-355`: 본문·제목 1~6·목록·그림·하이퍼링크·다단·머리글/바닥글·여백·가로 방향·표 열 너비·셀 채우기·RLE 테두리)를 지원하며 미표현 요소는 손실 경고로 알립니다.
  - `RichDocument`가 DOCX·HWPX·ODT·RTF·Markdown·TXT·PDF에서 블록 순서와 글자 단위 서식을 유지하며, `rich_table_cells.rs`·`convert_structured_table_cells.rs`(`PD-357`)가 `DOCX`·`ODT` 표 셀 내부 문단 정렬·줄 간격·글자 런 서식을 왕복 보존합니다.
- **비트 수준 엔진 최적화**: `crc32fast`를 감싼 `IeeeCrc32`, DEFLATE 크레이트를 감싼 DEFLATE 어댑터, SWAR 기반 UTF-16·XML·CSV 스캔, 64비트 `PackedCellCoordinate`(상위 32비트 행·하위 32비트 열), `SectorBitset`, `checked_*` 산술. `unsafe`는 C-ABI 브리지, Quick Look 래퍼, 데스크톱 셸의 OS 호출(프로세스 제한·글꼴 매핑)에만 둡니다. `--self-test`가 벤치마크와 결과 동일성을 검사합니다.
- **시트 엔진**(`SheetEngine`, `WorkbookEngine`, 오픈소스 수식·포맷 스택 기반): 수학·통계·논리·찾기·텍스트·재무(`PMT`, `NPV`, `IRR` 등)·날짜/시간·정보를 아우르는 **517종 내장 함수**, 증분 의존성 평가, 피벗(`compute_pivot`), 차트, 조건부 서식·유효성 검사, Analysis ToolPak·Solver. 셀 서식과 열 너비는 XLSX/ODS에 저장·복원됩니다.
- **오프라인 스마트 도구와 보안**: 출력 바이트를 `FormatDetector`로 사후 검증하는 `UniversalFormatConverter` 일괄 변환, `LocalSmartAssistant`(핵심 문장 요약, 문장 진단, 문서 비교), fail-closed `FormatDetector`·`XmlSanitizer`·`DocumentSecurityAuditor`(매직 바이트 위조, ZIP 폭탄, 경로 순회, XXE, 개인정보 비식별화).
- **PDF 스튜디오**: 원본 PDF의 그림·글꼴·링크·북마크·양식·주석·숨긴 레이어·쪽 레이블·첨부·XMP를 보존하는 쪽 편집과 저장(PD-170, PD-245, PD-266). PDF 읽기·쓰기는 셸이 띄우는 별도 워커 프로세스에서 하며, 옮기지 못한 항목은 경고로 알립니다.
- **BASE·BOARD**: 관계형 데이터베이스(`.eobase`)와 무한 캔버스 보드(`.eoboard`)는 ZIP 편집 패키지로 저장합니다. `BASE`는 `CSV·TSV·XLSX` 표 가져오기(`base-import.js`, `PD-357`)와 `XLSX·CSV·TSV` 내보내기를, `BOARD`는 선택 요소 서식 막대(`board-style-bar.js`)와 다중 요소 클립보드, 순수 벡터 `PDF` 내보내기를 지원합니다(PD-259, PD-260, PD-265, PD-357).
- **코파일럿**: 사용자가 등록한 AI 모델 서버(클라우드·로컬)와 대화하는 우측 패널. 요청은 셸의 Rust가 SSRF 방어 전송으로 보내고, 중지하면 진행 중인 요청의 소켓을 끊습니다(PD-253, PD-267).
- **참조 앱의 rhwp-studio 크롬 기준 디자인**(PD-098): 단일 SVG 아이콘 세트, 라이트·다크 테마, 테스트로 검사하는 WCAG 2.1 AA 명암비.

---

## 지원 포맷 매트릭스 (20종)

읽기·쓰기·보존 범위와 거부 상한은 [format-support.md](format-support.md)에 있습니다. 아래 표는 모듈별 요약입니다.

| 모듈 | 지원 확장자 | 기술 표준 / 컨테이너 규격 | 핵심 코덱 및 엔진 기능 |
| :--- | :--- | :--- | :--- |
| **Document** | `DOCX`, `DOC`, `ODT`, `RTF`, `MD`, `TXT` | ECMA-376 WordprocessingML (ZIP+XML), OLE2 Word, ISO/IEC 26300 ODF Text, RTF 1.9, CommonMark, UTF-8 | `OOXMLContainerCodec`, `ODFContainerCodec`, `OLE2ContainerCodec`, `RTFCodec`, `CommonMarkCodec`, 다단/구역 조판, 표 계산식, 변경 내용 추적, 메일 머지 |
| **HWP (한글)** | `HWP`, `HWPX`, `HWT`, `HWTX` | HWP 5.0 Binary (OLE2 CFBF `FileHeader`/`DocInfo`/`BodyText`), KS X 6101 OWPML (ZIP+XML) | `HWP5BinaryCodec`, `HWP5RecordHeader`, `HWPXContainerCodec`, 공문서 두문/결재란 표 양식, 머리말/꼬리말, 각주, 서식 템플릿, HWP ↔ HWPX/DOCX/PDF 변환 |
| **Pages (읽기·실험적 쓰기)** | `PAGES` | iWork IWA (ZIP + `Index/*.iwa`: Snappy 변형 청크 + protobuf 레코드). 구형 `index.xml`·암호화 문서는 명확한 안내와 함께 거부 | `pages_iwa`, `pages_proto`, `rich_read_pages`, `pages_write` (`PD-087`, `PD-162`, `PD-246`, `PD-355`): 본문, 제목 1~6, 목록, 하이퍼링크, 그림, 머리글/바닥글, 여백, 표 열 너비·셀 채우기·RLE 테두리 읽기/쓰기 및 `eoDocFlavor="pages"` 창 맥락 지원(원본 제자리 덮어쓰기는 차단) |
| **Sheet** | `XLSX`, `XLS`, `ODS`, `CSV`, `TSV` | ECMA-376 SpreadsheetML, OLE2 BIFF8, ISO/IEC 26300 ODF Spreadsheet, RFC 4180 CSV/TSV | `PackedCellCoordinate`, 517종 내장 수식 함수, `PivotTableEngine`, 10종 차트(`PD-402`), 스파크라인(`PD-406`), 이름 있는 셀 스타일(`PD-404`), 데이터 통합·목표값 찾기·고급 필터, `CSVStateMachineCodec`, 다중 정렬, 비연속 다중 범위(`sheet-multi-range.js`), 텍스트 나누기·중복 제거·텍스트 방향(`-90°..90°`), 조건부 서식·유효성 검사 |
| **Slide** | `PPTX`, `PPT`, `PPSX`, `ODP` | ECMA-376 PresentationML, OLE2 Presentation, ISO/IEC 26300 ODF Presentation | `PresentationDeckModel`, 16:9·4:3·A4·사용자 지정 크기(`PD-402`), `SnapGuideCalculator` 스마트 가이드·안내선, 그룹·회전·대칭·서식·배경·바닥글·숨기기(`PD-394`), 개체 클립보드(`slide-clipboard.js`), 캔버스 우클릭(`slide-context-menu.js`), 표 병합·그림 자르기·10종 차트·오디오/비디오(`PD-404`)·워드아트·수식·이동 경로/트리거·개요 보기·예행 연습·유인물/메모 인쇄(`PD-408`), 전환 52종·색 구성표(`PD-398`, `PD-1104`), `PresenterSession` 발표자 뷰 |
| **PDF Studio** | `PDF` | ISO 32000-1 / 32000-2 (`%PDF-1.x` / `%PDF-2.0`) | `PDFBinarySerializer`, `PDFStudioDocumentModel`, 동적 `/AcroForm` 양식 추출, 인쇄·미리보기, 단일 원본 증분 저장(`/StructTreeRoot`·`/FT /Sig` 보전, `PD-349`), 5종 주석·서명, 북마크 트리, 페이지 병합/분할/재배치/회전, 오피스 ↔ PDF 양방향 변환 |
| **BASE** | `EOBASE` | ZIP 패키지(`mimetype`·`manifest.json`·`model.json`), `application/vnd.consorsoffice.base+zip` | `native_package.rs`, 9종 필드, 수식, 데이터시트·보드·일정 보기, `CSV·TSV·XLSX` 표 가져오기(`base-import.js`), `XLSX·CSV·TSV` 내보내기 |
| **BOARD** | `EOBOARD` | ZIP 패키지(위와 같음, `media/`에 PNG·JPEG), `application/vnd.consorsoffice.board+zip` | `native_package.rs`, 도형·글·그림·차트·연결선, 선택 요소 서식 막대(`board-style-bar.js`), 다중 요소 클립보드, PDF 내보내기 |

---

## 아키텍처 개요 (Architecture Overview)

```text
ConsorsOffice/
├── Cargo.toml                        # Rust 워크스페이스 매니페스트, [patch.crates-io] 두 곳
├── rust-toolchain.toml               # 로컬 rustup 고정 툴체인(`.github/rust-toolchain-version`과 동기화, PD-1228)
├── package.json                      # 원커맨드 부트스트랩·검증 진입점(`scripts/dev.mjs`, 의존성 0개, PD-1228)
├── crates/consorsoffice-formats/        # 포맷 레지스트리, 코덱, 보안 가드, BASE·BOARD 패키지 (`PD-269` 허용 의존 사용, `PD-411`·`PD-414`·`PD-415` 클린룸)
├── crates/consorsoffice-formats/src/sheet_engine/  # 시트 엔진(517종 내장 함수, 피벗, Solver, XLSX/ODS/XLS/CSV/PDF)
├── crates/consorsoffice-app/            # IPC 라우터, 코파일럿 엔진, 쪽·슬라이드 조판 모델(`shell_layout.rs`), `--serve`, `--self-test`, `ui/` 모듈화 WebUI(`PD-375` 디자인 가드)
├── crates/consorsoffice-desktop/        # Tauri v2 셸: 창, 저장, PDF 내보내기·편집 워커, 코파일럿 전송, macOS 네이티브 메뉴 (`native_menu/`)
├── apps/hwp-studio/                  # 자립형 한글 편집기 프런트엔드(네이티브 `hwp_session` IPC, 런타임 npm 의존 0개, PD-1095)
├── apps/quicklook/                   # macOS 빠른 보기 확장(별도 워크스페이스)
├── vendor/                           # 패치한 사본(각 폴더의 PATCHES.md 또는 RHWP_PATCHES.md)
├── scripts/                          # 위생 가드, 번들 계약 검사, 모듈별 WebUI·DOM·실제 Chrome/WebKit 회귀 시험(`test-webui-*.mjs`, `webkit-dom/`, `hwp-roundtrip-cdp.mjs`)
└── docs/                             # 아키텍처, 포맷 지원, 성능, 정책 결정 기록(SSOT), 제품 명세
```

---

## 빠른 시작 (Quick Start)

### 시스템 요구 사항
- macOS 11.0 (Big Sur) 이상 (아키텍처별 Apple Silicon `arm64` / Intel `x86_64` `.dmg`, `PD-297`; 데스크톱 셸 빌드에는 Rust 1.93+, Node.js, Xcode 명령줄 도구 필요)
- Windows 설치형 데스크톱 앱: Windows 10/11 x64 및 WebView2 런타임 (데스크톱 셸 빌드는 MSVC 툴체인의 Rust 1.93+ 필요)
- Linux x64(AppImage·deb·rpm) 또는 arm64(deb): WebKitGTK 4.1과 glibc 2.35 이상, 예를 들어 Ubuntu 22.04, Debian 12, Fedora (데스크톱 셸 빌드에는 Rust 1.93+와 WebKitGTK 4.1 개발 패키지 필요)
- 크로스플랫폼 엔진 크레이트와 개발 전용 로컬 WebUI 서버 빌드는 Rust 1.93+(워크스페이스 MSRV, PD-269). 데스크톱 셸 크레이트는 1.93이 필요하고 CI는 1.93.1로 고정합니다(`.github/rust-toolchain-version`)

### 고정 툴체인

CI와 릴리스는 `.github/rust-toolchain-version`의 정확한 버전(지금 1.93.1)을 쓰고, 저장소 루트의 `rust-toolchain.toml`이 같은 버전과 구성 요소(`clippy`, `rustfmt`, `minimal`)를 로컬 `rustup`에 자동 고정합니다(PD-147, PD-1228). 공용 액션 `setup-rust`는 `.github/rust-toolchain-version`을 읽습니다.

```bash
rustup toolchain install "$(tr -d '[:space:]' < .github/rust-toolchain-version)" --profile minimal --component clippy,rustfmt
RUSTUP_TOOLCHAIN="$(tr -d '[:space:]' < .github/rust-toolchain-version)" cargo --version
```

버전을 올릴 때는 `.github/rust-toolchain-version`과 `rust-toolchain.toml`을 함께 바꾸고 같은 버전으로 `clippy`·`test` 전체를 돌린 뒤 한 커밋으로 올립니다. `node --test scripts/test-rust-toolchain-pin.mjs`가 두 파일과 공용 액션의 정합을 검사합니다.

Node.js는 `.nvmrc`의 `22`로 고정하고 워크플로·공용 액션의 `node-version`도 같은 값이어야 하며, 중복 원천인 `.node-version`은 두지 않습니다. 워크플로와 공용 액션 `setup-node-ci`는 같은 값을 `node-version`으로 넘기고 버전을 올릴 때는 `.nvmrc` 한 줄을 바꾼 뒤 워크플로·복합 액션의 `node-version`과 README·이 문서의 안내를 함께 맞춥니다. `node --test scripts/test-workflow-refs.mjs`가 세 곳의 버전 정합과 모든 Node 작업의 설정 여부를 검사합니다. `.editorconfig`는 UTF-8·LF·최종 줄바꿈과 Rust 4칸, JS·TS·JSON·YAML·CSS·HTML 2칸 들여쓰기를 정하고, `.gitattributes`는 루트 설정·소스·훅을 LF로, 벤더 파일·글꼴·패치를 바이트 그대로 고정합니다. `node --test scripts/test-root-config-contract.mjs`가 이 계약과 `.gitignore`·`.githooks/pre-push` 정합을 검사합니다(PD-811).

### 원커맨드 부트스트랩 및 검증 명령 (CI `checks`·`verify`와 같은 목록)

클린 체크아웃에서는 루트 `package.json`(의존성 0개, `scripts/dev.mjs` 위임, PD-1228) 명령 하나로 환경 준비·실행·검증에 진입할 수 있습니다.

```bash
npm run setup                                    # 원커맨드 부트스트랩: 툴체인 확인 + hwp-studio 번들 + consorsoffice-app 빌드 (`-- --with-webkit`으로 WebKit 포함)
npm run check                                    # 원커맨드 빌드·검사 진입: 툴체인 + 번들 확인 + 위생 가드 + fmt + 엔진 빌드 + clippy + Rust 단위 시험 + Node 가드
npm run dev                                      # hwp-studio 번들 자동 확인 뒤 데스크톱 셸 실행 (`npm run serve`는 로컬 WebUI 서버)
npm run test:fast                                # 변경 범위 Node 시험(--test-concurrency=4) + Rust 단위 시험
npm run test:ui                                  # UI 핵심 가드 5종 실행
node scripts/check-prepush.mjs                   # 병합 뒤 push 전 게이트: 위생 가드 + Quick Look --locked 메타데이터 + cargo fmt --all -- --check + 엔진 빌드 + cargo check --workspace + CI와 같은 cargo clippy(--workspace --exclude consorsoffice-desktop --all-targets -D warnings) + 전체 Node 시험(--test-concurrency=4, --changed 지원) + CI Semgrep 규칙(--changed 기본, --full-semgrep 지원) + WebKit HWP 정렬 단계 + WebKit CI 회귀 단계
git config core.hooksPath .githooks              # 선택: 위 게이트를 pre-push 훅으로 실행(저장소당 한 번)
node scripts/check-repo-hygiene.mjs
node scripts/check-security-local.mjs            # CI와 같은 npm audit(--audit-level=high) + Semgrep 검사 (--changed로 변경 파일만 빠르게 점검 가능)
node --test scripts/test-*.mjs
cargo fmt --all -- --check
cargo clippy --workspace --exclude consorsoffice-desktop --all-targets -- -D warnings
cargo test --workspace --exclude consorsoffice-desktop
cargo run -p consorsoffice-app -- --self-test

# 데스크톱 셸을 건드렸을 때
cargo clippy -p consorsoffice-desktop --all-targets -- -D warnings
cargo test -p consorsoffice-desktop
```

- 위생 가드는 타 서비스·앱·오픈소스 이름, AI 흔적, 수치 정합성(문서 숫자 동기화), XSS·CSP·셸 권한 계약을 검사합니다.
- 환경 변수 계약은 [environment-variables.md](environment-variables.md)와 `.env.example`에 있고 `node --test scripts/test-env-vars-contract.mjs`가 소스·워크플로·예시를 대조합니다. 비밀값은 이름만 두고 값은 저장소에 넣지 않습니다.
- 커밋 메시지는 `node scripts/check-commit-messages.mjs <base> <head>`(전체 SHA)로 검사합니다. `CONTRIBUTING.md`의 Conventional Commits 1.0.0 규칙(`type(scope): subject`, type은 정해진 목록, scope는 선택한 소문자 모듈·영역, subject는 영어 명령형·소문자 시작·마침표 없음·72자 이내)을 따르고, 전환 기간에는 기존 대괄호 한국어 제목도 허용합니다.
- flake 판정: 같은 시험이 러너 부하로 한 번 실패하고 재실행에서 통과하면 flake로 보고 기록하지 않는다. 같은 시험이 두 번 막히면 재실행하지 말고 바로 원인을 고친다. 시험에는 벽시계(ms) 단언을 쓰지 않고 훑은 글자 수·호출 횟수·예산 소비 같은 결정적 지표로 단언하며, 성능 측정은 `scripts/bench-*.mjs`와 [performance.md](performance.md)에 남긴다.
- 실제 WebKit DOM 시험(CI `webkit-dom`, PD-281·PD-469)은 `cargo build -p consorsoffice-app` 뒤 `mkdir -p .scratch/pw && npm install --prefix .scratch/pw --ignore-scripts playwright-core@1.56.1 && node .scratch/pw/node_modules/playwright-core/cli.js install webkit`으로 한 번 준비하고 `EO_PW_DIR=$PWD/.scratch/pw node scripts/webkit-dom/run.mjs`로 돌립니다(브라우저 위치는 `PLAYWRIGHT_BROWSERS_PATH`, 엔진 위치는 `EO_APP`, 분할 실행은 `EO_SHARD=1/4`처럼 지정). 일반 `node --test`에는 들어가지 않으며 브라우저가 없으면 실패합니다.
- 컨트롤 갤러리 스크린샷 회귀는 같은 준비로 `EO_ONLY=gallery node scripts/webkit-dom/run.mjs <captureDir>`를 실행합니다. 기준 이미지 갱신은 의도한 컨트롤 모양 변경에서만 `EO_UPDATE_CONTROL_GALLERY=1 EO_ONLY=gallery ...`로 다시 만들고 두 테마 캡처를 확대해서 확인한 뒤 커밋합니다(`docs/design-system.md` 6-2).
- `--self-test`는 포맷·수식·보안 불변식과 벤치마크의 결과 동일성을 확인합니다. 속도 하한은 release 빌드에서만 판정합니다(PD-082). 측정값은 [performance.md](performance.md)에 있습니다.

### CI/CD 워크플로 구성

- **`.github/workflows/ci.yml` (Push/PR 경량 게이트, PD-536)**: `changes`(`scripts/ci-select-scope.mjs`, 순수 `git diff` 기반 Fail-Open 영향 범위 판정)와 `checks`(위생 가드, 디자인 가드, 커밋 메시지 검사, 핀 검증)가 병렬 시작되고, 이어서 영향 범위 `node-tests`(동적 1~6샤드), Rust 변경 시 `rust-clippy`, UI/HWP 변경 시 `hwp-bundle`(한글 편집기 번들·리눅스 엔진 바이너리 1회 사전 빌드와 번들 의존 `hwp-studio` Node 시험 6파일 실행) → `webkit-dom` 대표 샤드(`1/4`) 및 HWP 변경 시 `webkit-dom-hwp`(`EO_ONLY=hwp`)가 사전 빌드 아티팩트를 공유해 실행합니다. `ci-full.yml`과 릴리스 빌드의 Tauri CLI는 `scripts/tauri-cli` lockfile에서 설치한 경로를 씁니다.
- **`.github/workflows/ci-full.yml` (야간·릴리스 전 전체 게이트, PD-536)**: 매일 야간 스케줄(`0 18 * * *`, 03:00 KST), 수동 실행(`workflow_dispatch`), 릴리스 전 필수 호출(`workflow_call`)로 전체 게이트(`checks`, 10샤드 `node-tests`+`sonar` 커버리지 병합, Linux 엔진 `fmt`·라이선스·Clippy·시험·자체 점검을 통합한 `checks-rust`, `rust-windows`, `verify`, `verify-quicklook`, `hwp-bundle` → 4샤드 `webkit-dom`+`webkit-dom-linux`, `verify-linux`, `verify-windows`)를 빠짐없이 실행합니다. 어느 잡이든 실패·취소되면 `notify-failure`(`scripts/ci-full-alert.mjs`)가 요약·주석·선택적 HTTPS 웹훅·야간 단일 알림 이슈로 통지합니다. PR 실행에서는 `setup-node-ci`·`cache-tauri-tools`·`rust-cache`·WebKit 캐시를 읽기 전용으로 복원해 기본 브랜치 캐시 축출을 막습니다. `verify-quicklook`은 universal Quick Look 확장을 빌드한 뒤 `scripts/verify-quicklook-runtime.mjs --plug-ins-dir target/quicklook/PlugIns`로 `.appex` 존재·codesign·`pluginkit` 등록·`qlmanage -t -x` 썸네일 PNG를 하드 게이트로 검증합니다(PD-683, PD-792). `--plug-ins-dir`은 확장을 데스크톱 번들의 문서 형식·내보내는 UTI를 담은 임시 컨테이너 앱에 넣어 서명·등록하고, 렌더가 끝나면 임시 앱과 `pluginkit`·`lsregister` 등록을 정리합니다. `verify-linux`와 릴리스 Linux 잡은 `scripts/verify-linux-bundles.mjs`로 AppImage·deb·rpm의 정확히 하나 일치, 패키지 목록의 필수 경로, 추출 바이너리의 `--version`·`ldd`·GLIBC 상한·`.desktop` 메타데이터를 하드 게이트로 확인합니다(PD-522, PD-694). 릴리스 Linux 빌드는 `--signed`로 각 패키지 옆의 비어 있지 않은 `.sig`까지 확인하고, 공개 릴리스의 Linux 패키지·서명·매니페스트는 `release-artifact-smoke.yml`의 `linux-updater-verify` 잡이 공개 키로 검증합니다(PD-789).
- **Linux 패키지 클린 컨테이너 설치 검증 (PD-697)**: `ci-full.yml`의 `verify-linux`가 빌드한 deb와 rpm을 각각 `ubuntu:22.04`·`fedora:44`의 새 컨테이너에 설치해 의존성 해결·설치 파일·실행 권한·데스크톱/MIME 등록을 확인하고 제거 뒤 파일·자원 디렉터리·데스크톱 데이터베이스 참조 잔재가 없어야 통과합니다(`scripts/verify-linux-pkg-install.mjs`). 구조·제어 필드·GLIBC 검사는 기존 `verify-linux-bundles.mjs`를 그대로 쓰고, 실패 시 `linux-pkg-install-logs/`를 `consorsoffice-linux-pkg-install-logs` 아티팩트로 올립니다. push 게이트에는 넣지 않습니다.
- **Windows Authenticode 서명 상태 게이트 (PD-523, PD-701)**: `ci-full.yml`의 `verify-windows`와 `release.yml`의 `build-windows-release`가 빌드 직후 `scripts/verify-windows-signing.ps1`로 `ConsorsOffice.exe`와 NSIS 설치기의 Authenticode 상태를 검사합니다. 현재 기대값은 `NotSigned` 한 줄이며, 서명을 켜면 그 줄을 `Valid`로 바꿔 상태 `Valid`·서명 인증서·timestamp 인증서를 모두 요구합니다. 빈 경로·파일 누락·도구 부재·상태 불일치·`NotSigned`의 서명 흔적은 모두 실패로 끝나고 단계는 `continue-on-error`나 `|| true` 없이 실행됩니다.
- **macOS 패키지 launch smoke (PD-688)**: `ci-full.yml`의 `verify`(야간·수동·릴리스 전 호출)와 `release.yml`의 `release-macos`가 `scripts/verify-macos-launch.mjs`로 패키징된 `.app`을 `/usr/bin/open -n --stdout --stderr`로 정상 기동해 새 프로세스가 정착 시간 동안 살아 있는지 보고 `SIGTERM`→`SIGKILL`로 한도 안에 끝내는지 확인합니다. push 게이트(`ci.yml`)에는 넣지 않습니다. 앱 stdout·stderr, `open` 출력, 요약을 `artifacts/macos-launch-smoke/`에 남기고 실패 시 `consorsoffice-macos-launch-smoke-logs-ci` 또는 `consorsoffice-macos-launch-smoke-logs-<platform>` 아티팩트로 올립니다. CI·릴리스 빌드 산출물은 ad-hoc 서명이고 quarantine 속성이 없어 서명·공증 게이트 없이 실행되며, 내려받은 이미지의 Gatekeeper 첫 실행 절차는 README를 따릅니다.
- **Linux AppImage FUSE-less smoke (PD-522, PD-695)**: `ci-full.yml`의 `verify-linux`(야간·수동·릴리스 전 전체 게이트)가 빌드한 AppImage 정확히 하나를 골라 `scripts/verify-linux-appimage-smoke.mjs`로 실행합니다. 스크립트는 `APPIMAGE_EXTRACT_AND_RUN=1`과 `timeout -k 5 150 xvfb-run -a -s "-screen 0 1280x1024x24"` 아래에서 기존 `--smoke` 단계를 돌리고, 종료 코드 0과 `smoke: all steps passed` 완료 줄을 함께 확인합니다. 실행 실패·종료 코드 124/137 타임아웃·신호 종료·완료 줄 없는 조기 종료·도구 부재는 모두 하드 실패이며 `continue-on-error`나 `|| true`를 쓰지 않습니다. push 게이트(`ci.yml`)에는 넣지 않습니다. stdout·stderr·요약을 `artifacts/linux-appimage-smoke/`에 남기고 실패 시 `consorsoffice-linux-appimage-smoke-logs` 아티팩트로 올립니다. 호스팅 Linux 러너 실행은 아직 확인하지 않았습니다.
- **Linux GUI smoke (PD-677, PD-699)**: `.github/workflows/linux-gui-smoke.yml`은 매일 스케줄과 수동 실행만 받는 비차단 워크플로로 push·릴리스 게이트에 넣지 않습니다. 릴리스 프로파일 데스크톱 셸을 빌드해 가상 디스플레이 아래 외부 드라이버로 fixture 열기·편집기 화면·저장·재열기·종료를 확인하고, 실행 전 포털 D-Bus 서비스 파일 두 개(`Desktop`·`Documents`)를 지웁니다. `scripts/linux-gui-smoke/run.mjs`가 표준출력·표준오류·요약(`smoke-stdout.txt`·`smoke-stderr.txt`·`smoke-summary.txt`)을 `$RUNNER_TEMP/linux-gui-smoke-logs`에 남기고 프로세스 종료를 확인하며, 실패 시 `linux-gui-smoke-logs`·`linux-gui-smoke-captures` 아티팩트와 작업 요약·오류 주석으로 가시화합니다. classic 드라이버 경로를 유지하고 embedded 드라이버 결정은 PD-687과 함께 보류합니다.
- **Windows NSIS 설치기 수명주기 스모크 (PD-523, PD-700)**: `ci-full.yml`의 `verify-windows`(야간·수동·릴리스 전 전체 게이트), `release.yml`의 `build-windows-release`, `release-artifact-smoke.yml`의 `windows-artifact-smoke`가 `scripts/smoke-windows-installer.ps1`로 조용한 설치(`/S`)→설치 디렉터리·실행 파일·제거 프로그램·바로 가기·제거 레지스트리·16개 파일 연결 등록 확인→설치된 실행 파일 `--smoke`→조용한 제거(`/S`)→잔재 없음 확인을 하드 게이트로 실행합니다. 스크립트는 `artifacts/windows-installer-lifecycle/`에 `lifecycle.log`·`summary.txt`·`installed-smoke-stdout.txt`·`installed-smoke-stderr.txt`를 남기고 실패 시 `consorsoffice-windows-installer-lifecycle-logs`·`consorsoffice-windows-installer-lifecycle-logs-release`·`consorsoffice-windows-installer-lifecycle-logs-artifact-smoke` 아티팩트로 올립니다. push 게이트(`ci.yml`)에는 넣지 않으며, 설치기 내용 검사는 `7z`가 없으면 실패합니다.
- **Windows PE import 하드 게이트 (PD-703)**: `.cargo/config.toml`이 `x86_64-pc-windows-msvc`에 `+crt-static`을 적용하고, `ci-full.yml`의 `verify-windows`와 `release.yml`의 `build-windows-release`가 빌드 뒤 `scripts/audit-windows-pe-imports.mjs target/release target/release/bundle/nsis`로 실행 파일·최상위 DLL·NSIS 설치기를 검사합니다. `scripts/smoke-windows-installer.ps1`은 조용한 설치 뒤 실행 전에 설치 디렉터리의 실행 파일·DLL·제거 프로그램을 같은 스크립트로 감사합니다. `api-ms-win-crt-*`·`ucrtbase`·`vcruntime`·`msvcp`·`msvcr` 등 VC++ 런타임 가져오기, 경로·스크립트·`node` 부재, 파싱 실패는 모두 하드 실패이며 push 게이트(`ci.yml`)에는 넣지 않습니다.
- **`.github/workflows/release.yml`**: `prepare` 이후 `full-gate`(`ci-full.yml` 호출, `expected_sha` 검증)가 먼저 통과해야 macOS/Windows/Linux 릴리스 빌드가 시작됩니다. 모든 빌드·발행 잡이 `assert-sha`로 트리거 커밋 SHA를 검증하며 `prepare-desktop-build`가 플랫폼별 Rust·npm 캐시를 복원해 빌드합니다. 각 빌드 잡은 산출물을 스테이징한 뒤 `scripts/release-assets.mjs verify-platform`으로 데스크톱 설정의 업데이터 공개 키에 대한 서명, 신뢰 주석 버전, 매니페스트 URL을 하드 게이트로 확인하고, 발행 잡은 `manifest`로 `latest.json`을 쓴 뒤 `verify`로 버전·플랫폼 키·URL·서명 항목과 패키지 바이트를 다시 확인한 다음 체크섬을 만듭니다. 발행 뒤에는 `scripts/post-release-check.mjs`가 업로드된 18개 파일, 프리릴리스 여부, `latest.json` 서명·URL·`SHA256SUMS.txt` 일치, 정식 릴리스의 `/releases/latest` 포인터를 검증하고 끝에서 `scripts/release-timing-report.mjs`가 직전 실제 빌드 릴리스 대비 단계·잡 소요 시간 회귀를 요약합니다.
- **`.github/workflows/latest-guard.yml`**: `release` 발행·편집 시점과 매일 정기 실행으로 `/releases/latest`가 가장 높은 안정 태그(`vMAJOR.MINOR.PATCH`)를 가리키는지와 자산·매니페스트·체크섬이 온전한지 읽기 전용으로 점검합니다(`scripts/latest-guard.mjs`).
- **`.github/workflows/release-artifact-smoke.yml` (PD-680, PD-690, PD-700, PD-702, PD-789)**: `release` 발행, 매일 정기 스케줄, 수동 실행(`tag` 입력)으로 공개 릴리스의 Windows x64 설치 파일과 Linux x64 deb를 깨끗한 러너에 내려받아 `SHA256SUMS.txt`·`latest.json` 버전을 검사하고(`scripts/release-artifact-smoke.mjs`), Windows 설치기 수명주기·`--smoke`와 deb 설치·버전·`--smoke` 시나리오를 실행합니다. Windows 수명주기 실패 로그는 `consorsoffice-windows-installer-lifecycle-logs-artifact-smoke` 아티팩트로 올립니다. Linux 러너의 `linux-updater-verify` 잡은 공개 릴리스의 x64 AppImage·deb·rpm과 arm64 deb, 각 `.sig`, `SHA256SUMS.txt`, `latest.json`을 받아 `verify-updater`로 체크섬, 버전·플랫폼 키·URL·서명 항목, 데스크톱 설정 공개 키에 대한 minisign 서명을 하드 게이트로 확인합니다. macOS 러너의 `macos-updater-verify` 잡은 공개 릴리스의 macOS 업데이터 아카이브 2개와 `.sig`, `SHA256SUMS.txt`, `latest.json`을 받아 같은 `verify-updater` 검증을 실행합니다. push 게이트와 `release.yml` 빌드 게이트에는 넣지 않습니다.
- **`.github/workflows/dependency-audit.yml`**: 잠금 파일(`package-lock.json`·`Cargo.lock`) 변경 PR·푸시와 매주 정기 실행으로 `apps/hwp-studio`·`scripts/tauri-cli`·`docs-site`의 `npm audit --audit-level=high` 게이트와 `Cargo.lock`·`apps/quicklook/rust/Cargo.lock`의 `cargo audit --json` 검사를 실행합니다. `scripts/cargo-audit-report.mjs`는 보고서 스키마와 적재된 advisory DB를 확인한 뒤 허용 목록에 없는 취약점이 하나라도 있으면 실패합니다. 예외는 `.cargo/audit-allowlist.json`에 `advisory`·`package`·`expires`·`reason`을 모두 적은 항목만 허용하며 만료된 항목, 근거가 빠진 항목, 보고서가 비어 있는 네트워크 실패는 모두 실패입니다.
- **의존성 자동 PR 미사용 (PD-802 변경)**: 1인 프로젝트 운영 정책에 따라 `.github/dependabot.yml` 자동 PR 설정은 제거했고(`scripts/test-workflow-refs.mjs`가 부재를 고정), 의존성 취약점 점검은 위 `.github/workflows/dependency-audit.yml`이 맡습니다.
- **`.github/workflows/size-probe.yml`**: 수동 실행(`workflow_dispatch`) 전용으로 Linux x64·Windows x64 데스크톱 실행 파일의 `strip = "symbols"` 대 `strip = "none"` 크기 차이를 측정해 잡 요약에 기록합니다(`PD-397`).
- **macOS 깊은 시험 P2 판정(PD-691)**: 캐시 예산(10 GiB)은 현행 Rust·npm·WebKit·도구 바이너리 캐시 가족과 PR 읽기 전용·실패 시 저장 제한만 유지해 소스 기준으로 패스합니다. 네이티브 UI 자동화, 메뉴·파일 연결 GUI 실행 시험, 앱 universal 빌드, 유료 러너는 스킵하고 Rust 메뉴·열기 경로 시험, `Info.plist` 정적 검증, `--smoke`, Linux WebKit DOM, 수동 QA를 유지합니다. Quick Look universal 슬라이스 검증은 `verify-quicklook`에 남습니다. 실제 저장소 캐시 사용량과 호스팅 러너 실행은 미확인입니다.
- **워크플로 환경변수·시크릿 계약 (PD-807)**: 워크플로 시크릿은 `GITHUB_TOKEN`(내장, `latest-guard.yml`·`release-artifact-smoke.yml`·`release.yml`·`ci-full.yml`의 `GH_TOKEN`), `TAURI_SIGNING_PRIVATE_KEY`·`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`(`release.yml`의 세 빌드 단계), `SONAR_TOKEN`(`ci-full.yml`의 `sonar`), `APPLE_SIGNING_IDENTITY`·`APPLE_CERTIFICATE`·`APPLE_CERTIFICATE_PASSWORD`·`APPLE_TEAM_ID`·`APPLE_API_KEY`·`APPLE_API_KEY_ID`·`APPLE_API_ISSUER`(macOS 서명·공증), `CI_ALERT_WEBHOOK_URL`(`ci-full.yml`의 `notify-failure`)다. 모든 참조는 `env:` 또는 재사용 워크플로 `secrets:` 매핑으로만 넘기고 `run`·`with`·`if` 안에 직접 쓰거나 `secrets: inherit`를 쓰지 않는다. `release.yml`의 `full-gate`는 `ci-full.yml`이 선언한 9개 시크릿을 같은 이름으로 전달한다. 시크릿 값은 로그·아티팩트·`GITHUB_ENV`·`GITHUB_OUTPUT`·`GITHUB_STEP_SUMMARY`에 쓰지 않으며, `macos-signing.mjs setup`이 `GITHUB_ENV`에 남기는 것은 모드와 임시 키체인·키 파일 경로뿐이다. `GITHUB_ENV`·`GITHUB_OUTPUT` 기록은 한 줄 `KEY=value`만 쓰고 업스트림 값에 CR/LF가 있으면 실패한다. env 이름은 워크플로·잡·단계 범위에서 중복·그림자를 두지 않는다. 시크릿을 넣은 실제 호스팅 러너 실행은 미확인이다.
- **워크플로 계약 테스트**: `scripts/test-workflow-refs.mjs`와 `scripts/test-rust-toolchain-pin.mjs`가 모든 워크플로·액션의 외부 액션 40자 SHA와 `# vX.Y.Z` 버전 주석 고정·동일 액션의 주석과 SHA 대응 일관성, `docker://` 이미지 `@sha256:` 다이제스트 고정, 로컬 `./` 대상의 존재와 리포지토리 내부 경로, `persist-credentials: false`, `permissions`, `timeout-minutes`, PR 읽기 전용 캐시, 스크립트·잠금 파일 경로 존재, 고정 Rust 버전을 검증합니다(`PD-359`, `PD-800`). `test-rust-toolchain-pin.mjs`는 `.cargo`에 `config.toml`과 `audit-allowlist.json` 두 파일만 두고 `config.toml` 내용이 Windows x64 정적 CRT 타깃 플래그뿐인지(alias·빌드 덮어쓰기·레지스트리/소스 교체 없음), 매니페스트 MSRV와 루트 `rust-toolchain.toml`이 `.github/rust-toolchain-version` CI 고정값과 맞는지, CI·스크립트의 cargo 패키지·기능·매니페스트·fuzz 대상/씨앗 경로가 실존하는지도 확인합니다(`PD-821`, `PD-1228`). `test-workflow-refs.mjs`는 시크릿의 env·secrets 매핑 전용 사용, 문서에 기록한 시크릿 이름 집합, 잡·단계 env 중복·그림자 부재, `GITHUB_ENV`·`GITHUB_OUTPUT` 기록 줄의 식·시크릿 비보간도 확인합니다(`PD-807`). macOS 러너 라벨은 버전을 명시한 `macos-15`·`macos-15-intel`로 고정하고 `macos-latest`를 쓰지 않으며, 모든 macOS 잡에 `timeout-minutes`를 둡니다. `ci-full.yml`의 `verify`·`verify-quicklook`은 잡 전체를 `if`로 건너뛰지 않고 잡 안의 fail-open 경로 관문(문서 전용 변경만 스킵, 판단 불가 시 실행)으로 단계를 제어해 필수 검사가 대기 상태로 남지 않게 합니다(`PD-686`). Linux 바이너리·패키지를 만드는 잡은 `ubuntu-22.04`(arm64는 `ubuntu-22.04-arm`)로 고정하고 산출 실행 파일에 `scripts/check-linux-glibc.mjs`의 GLIBC 2.35 상한 검사를 하드 게이트로 붙이며, Linux 아티팩트를 만들지 않는 잡만 `ubuntu-latest`에 둡니다(`PD-693`). Windows 잡 여섯 개는 `windows-latest`로 유지하고 모든 Windows 잡과 WebView2 단언·설치기 수명주기·데스크톱 셸 스모크 단계에 `timeout-minutes`를 둡니다. 앱·설치기를 실행하는 Windows 잡은 `scripts/check-windows-webview2.ps1`로 WebView2 Evergreen 런타임 존재와 `x.y.z.w` 버전 형식을 단언하고 버전을 콘솔과 잡 요약에 남기며, Windows 잡의 캐시 쓰기는 `refs/heads/main`에서만 허용하고 다른 ref는 읽기 전용으로 복원합니다(`PD-704`). npm 캐시 키는 설치에 쓰는 두 잠금 파일 해시와 OS·아키텍처를 포함하고 내용 주소 캐시 디렉터리만 복원하며, 컴파일된 Rust 대체 캐시는 잠금 파일 다이제스트 정확 키만 복원합니다(`PD-804`). `PD-809` 계약 시험은 12개 워크플로의 `on:` 이벤트 허용 목록, `pull_request_target`·`paths-ignore`·최상위 쓰기 권한 부재, `workflow_dispatch`·`workflow_call` 입력의 env 경유와 검증, 릴리스 태그 트리거와 버전 검증 정합을 고정합니다.

### 사이트·README 스크린샷과 시연 영상

`node scripts/capture-site-media.mjs`가 실제 앱을 위 WebKit 하네스로 조작해 `docs-site/public/media/`의 스크린샷(모듈 10종, 라이트·다크, WebP·PNG)과 시연 클립(라이트·다크 각각 mp4·webm·포스터, README용 GIF), 소셜 미리보기 `docs-site/public/og.png`(시트 화면 1600×1000)를 다시 만듭니다. 준비물은 WebKit 시험과 같고(엔진 빌드, `EO_PW_DIR`, `PLAYWRIGHT_BROWSERS_PATH`, 편집기 번들) 인코더로 `ffmpeg`·`cwebp`·ImageMagick이 필요합니다. `--only shots|clips`, `--ids doc,sheet`로 일부만 다시 만들 수 있고 입력 샘플은 `docs/media-src/`에 있습니다.

### 한글 편집기 번들 준비

데스크톱 셸 빌드와 한글 편집기 시험은 생성된 번들 `crates/consorsoffice-app/ui/hwp-studio/`(추적하지 않음, WASM 없음, 글꼴 제외 4 MiB 예산, `PD-1095`)가 필요합니다. HWP 엔진은 Rust 워크스페이스 `rhwp` 크레이트(`default-features = false`, MIT)로 네이티브 컴파일되며 `hwp_session` IPC로 통신합니다.

```bash
node scripts/build-hwp-studio.mjs   # apps/hwp-studio 번들을 ui/hwp-studio에 생성 및 정적·무-WASM 검사
cargo run -p consorsoffice-desktop     # 데스크톱 셸 실행
```

번들 `ui/hwp-studio/`가 없으면 데스크톱 셸의 `build.rs`가 빌드를 실패시킵니다. 개발 전용 로컬 WebUI는 `cargo run -p consorsoffice-app -- --serve 8787`입니다.

### 오픈소스 이식 규칙

새로 짜기 전에 비슷한 기능을 구현한 오픈소스를 먼저 찾고, 다음 순서로 판단해 결과를 결정 기록(PD)에 적습니다.

1. 허용 라이선스의 유지되는 크레이트·라이브러리를 그대로 쓸 수 있는가. 엔진 크레이트(`formats`·`sheet`·`layout`·`app`)도 쓸 수 있습니다(PD-269가 PD-053·PD-095의 무의존 방침을 대체). 버전은 데스크톱 셸이 이미 푸는 것에 맞추고 루트 `Cargo.toml`의 `[workspace.dependencies]`에 한곳으로 둡니다. 전이 의존의 라이선스를 확인하고 `THIRD_PARTY_NOTICES.md`에 올립니다(PD-101의 절차). 크레이트는 얇은 어댑터로만 감싸고 크레이트 내부 로직을 다시 짜지 않으며, 상한·Fail-Closed는 어댑터에 남깁니다. 같은 기능을 직접 짠 코드와 두 벌 두지 않습니다.
2. 이미 쓰는 의존성이나 기존 모듈에 같은 기능이 있는가.
3. 없을 때만 참조 구현의 함수를 안전한 Rust(엔진) 또는 바닐라 JS(WebUI)로 이식하고 비트·워드 단위로 최적화합니다. 측정 전후 수치를 남깁니다. 크레이트로 바꿀 때도 `cargo run --release -p consorsoffice-app -- --self-test`를 같은 기기에서 3회씩 돌려 중앙값을 비교합니다.

이식할 때 지키는 규칙은 다음과 같습니다.

- **허용 라이선스만.** MIT, Apache-2.0, BSD, Zlib, OFL 등. GPL·LGPL·AGPL·MPL 계열은 복사하지 않습니다.
- MPL-2.0 크레이트를 수정 없이 링크하는 것은 고지(`THIRD_PARTY_NOTICES.md`)를 조건으로 허용한다.
- **원본 구조를 유지합니다**(이식한 코드에 해당). 원본의 모듈 경계·함수 이름·알고리즘 순서를 따라 옮기고, 바꾼 점은 주석이나 결정 기록에 적습니다. 원본을 우리 방식으로 다시 설계하지 않습니다.
- **출처 주석.** 파일 머리 주석에 "참조 구현", 라이선스, 저작권자, 원본 경로·줄 범위를 적습니다.
- **`THIRD_PARTY_NOTICES.md`.** 가져온 코드와 데이터의 출처와 라이선스 전문을 올립니다. 이 파일이 타 프로젝트 이름을 쓸 수 있는 유일한 곳입니다. 다른 문서·주석·커밋에서는 "참조 앱"·"참조 구현"처럼 역할로 씁니다.
- **vendor 사본.** 패치한 의존 사본은 `vendor/` 아래에 두고, 폴더의 `PATCHES.md`(svg2pdf 사본은 `RHWP_PATCHES.md`)에 출처 버전·바꾼 파일과 줄 수·다시 적용할 곳을 적습니다. 루트 `Cargo.toml`의 `[patch.crates-io]`로 연결합니다.
- **상한 없는 경로를 따르지 않습니다.** 참조 구현이 입력 크기에 상한을 두지 않았다면 예산을 두고 넘으면 Fail-Closed로 거부하며, 악의적 입력 시험을 함께 넣습니다.
- 정책·기본값을 바꾸면 `docs/policy-decisions.md`를 갱신합니다(마지막 PD 번호 다음).

---

## 릴리스 패키지와 플랫폼별 빌드

릴리스 노트는 `docs/releases/v<버전>.md`에 한국어(`## 변경 사항`)·영어(`## Changes`)로 직접 쓴다. 파일이 있으면 릴리스 작업이 본문으로 쓰고, 없으면 자동 생성 노트를 쓴다(PD-274). 노트 파일이 비었거나 두 언어 절·macOS 내려받기 줄이 빠지면 릴리스 작업이 빌드 전에 실패한다(`scripts/release-notes.mjs`, PD-794). macOS 설치 파일이 아키텍처별로 둘이므로(PD-297) 노트 끝에 어떤 파일을 받는지 한 줄을 넣는다. 한국어는 `Mac은 Apple Silicon(M1 이후)이면 ConsorsOffice-macos-arm64.dmg, Intel이면 ConsorsOffice-macos-x64.dmg를 받습니다.`, 영어는 `On a Mac, download ConsorsOffice-macos-arm64.dmg for Apple Silicon (M1 and later) or ConsorsOffice-macos-x64.dmg for Intel.`이다.

**공개된 릴리스는 다시 빌드하지 않습니다(PD-283).** QA가 드래프트를 공개하면 태그가 생기고 그 태그 push가 릴리스 작업을 다시 시작합니다. 태그의 릴리스가 이미 공개돼 있으면 `prepare` 잡이 빌드와 발행을 모두 건너뛰고, 어떤 경로로도 공개된 자산을 덮어쓰지 않습니다. 공개된 버전을 고쳐 내려면 새 버전(태그)으로 냅니다. 수동 실행(`publish=true`)이 공개된 버전을 가리키면 빌드 전에 실패합니다.

**발행 잡이 `403 Resource not accessible by integration`으로 실패했을 때.** 빌드 잡이 끝났다면 산출물은 Actions 아티팩트에 남아 있습니다. 공식 문서는 릴리스 만들기·고치기의 대상 커밋이 기본 브랜치와 비교해 `.github/workflows/` 파일을 더하거나 바꾸면 `GITHUB_TOKEN`으로는 권한을 줄 수 없다고 적습니다. 빌드가 한 시간 넘게 걸려 그 사이 main에 워크플로 변경을 올리면 이 상태가 됩니다. 403은 지금까지 수동 실행(`workflow_dispatch`)에서만 났고 원인은 아직 확정되지 않았습니다(PD-283 6항 (d)). 수동 실행이 필요해 발행 잡을 돌렸을 때 쓰기 403이 나오면 다음 두 로그로 원인을 확정합니다.

1. **"Record the token's release access and the workflow drift of the target" 단계.** releases 읽기 응답의 `HTTP/` 줄과 `x-accepted-github-permissions`·`x-github-request-id` 헤더, 그리고 대상 커밋과 기본 브랜치의 `.github/workflows/` 차이 경고(`::warning::The release target <sha> differs from <branch> in workflow files, so the release write may be refused with 403 ...`)를 확인합니다. 경고가 있으면 대상 커밋의 워크플로 파일이 기본 브랜치와 다릅니다.
2. **"Create or update the GitHub Release" 단계.** 실패한 쓰기의 `< HTTP/` 상태 줄과 `< x-accepted-github-permissions:`·`< x-github-request-id:` 헤더를 확인합니다. 같은 요청 ID의 응답과 권한 헤더 값을 경고 유무와 함께 대조해 워크플로 파일 차이 가설을 유지하거나 기각합니다.

두 단계 모두 토큰을 찍지 않습니다. 가설이 유지되면 권한 선언을 넓히지 않고(워크플로 권한이 있는 개인 토큰은 시크릿 변경이라 승인 필요) 릴리스를 태그 push로 시작합니다. 기각되면 두 로그의 상태·헤더·요청 ID를 정책 결정 기록에 남깁니다. 드래프트는 로컬에서 이렇게 채웁니다. 대상 커밋은 그 실행의 `headSha`입니다.

```bash
RUN=<run id>; VER=<버전>
SHA=$(gh run view "$RUN" --json headSha --jq .headSha)
gh run download "$RUN" -p 'release-*' -D .scratch/release-dl
mkdir -p .scratch/release-assets
find .scratch/release-dl -type f -exec mv {} .scratch/release-assets/ \;
node scripts/release-assets.mjs manifest .scratch/release-assets "$VER"     # latest.json
node scripts/release-assets.mjs checksums .scratch/release-assets          # SHA256SUMS.txt
gh release create "v$VER" .scratch/release-assets/* --draft --target "$SHA" \
  --title "ConsorsOffice v$VER" --notes-file "docs/releases/v$VER.md"
# 드래프트가 이미 있으면 create 대신:
#   gh release edit "v$VER" --target "$SHA" --notes-file "docs/releases/v$VER.md"
#   gh release upload "v$VER" .scratch/release-assets/* --clobber
```

개인 계정으로 워크플로 파일이 다른 커밋을 대상으로 삼으려면 `gh auth refresh -s workflow`로 `workflow` 범위가 있어야 합니다. 드래프트 확인 뒤 QA가 공개하며, 공개된 릴리스에는 `upload --clobber`를 쓰지 않습니다.

**업데이트.** 설치된 앱은 하루 1회 이하로 새 릴리스를 확인합니다(도움말 메뉴에서 끌 수 있습니다). 새 버전이 있으면 카드와 타이틀바 코파일럿 왼쪽 업데이트 버튼(**업데이트 설치**, 호버·키보드 포커스 시 **설치하고 다시 시작**)이 나타나며, 앱이 릴리스에서 패키지를 내려받아 앱에 들어 있는 공개 키로 서명을 확인한 뒤 설치하고 다시 시작합니다. 저장하지 않은 변경 사항이 있는 창이 있으면 설치하지 않고, 서명이 맞지 않는 패키지는 설치하지 않습니다. `.deb`·`.rpm` 업데이트는 관리자 권한을 요청하며, 업데이터가 다루지 못하는 설치 형태는 릴리스 페이지에서 직접 받습니다(카드에 버튼이 있습니다). 릴리스에는 패키지마다 `.sig` 파일과 업데이터가 읽는 `latest.json`도 들어 있습니다. 실기기에서 v0.2.1 → v0.2.3 업데이트 조회를 확인할 때는 v0.2.1을 먼저 실행하고 v0.3.0은 뒤에 실행합니다. `update-check.json`의 하루 쿨다운(`CHECK_INTERVAL_SECS = 86_400`)은 시도 시각을 먼저 기록하므로 v0.3.0을 먼저 켜면 같은 날 v0.2.1의 조회가 막히고, v0.3.0은 v0.2.3을 새 버전으로 보지 않습니다. 순서를 바꿨다면 조회 전에 `update-check.json`을 지우거나 `last_check`를 24시간 이상 지난 값으로 고칩니다(PD-660).

#### macOS

macOS 릴리스는 아키텍처별 디스크 이미지 `ConsorsOffice-macos-arm64.dmg`(Apple Silicon)와 `ConsorsOffice-macos-x64.dmg`(Intel)로 배포됩니다(macOS 11 이상, PD-297). 이전 유니버설 이미지로 설치한 앱은 업데이터가 자기 아키텍처의 패키지를 받습니다. 이미지를 열어 **ConsorsOffice**를 `/Applications`로 끌어다 놓습니다. 앱은 Windows와 같은 Tauri v2 데스크톱 셸(WKWebView)로, WebUI가 내장되어 있고 모든 명령이 Rust 엔진에서 프로세스 안에서 실행되며 네트워크 연결이 필요 없습니다. 표준 메뉴 막대와 Command 단축키(⌘C/⌘V/⌘X/⌘A/⌘Z/⌘S/⌘O/⌘W/⌘Q)가 동작하고, Finder의 "다음으로 열기"와 더블 클릭은 파일을 새 창에서 엽니다. ⌘Q·Dock의 종료·AppleScript `quit`·시스템 종료로 끝내면 각 창의 저장 / 저장 안 함 / 취소 확인을 거칩니다(PD-189). Windows의 로그오프·시스템 종료와 Linux의 `SIGTERM`·`SIGHUP`도 저장 안 된 창이 있으면 같은 확인을 거칩니다(PD-191).

서명·공증은 자격증명이 없으면 지금처럼 ad-hoc 서명만 합니다(PD-094, PD-143, PD-658). `release.yml`과 `ci-full.yml`은 `APPLE_SIGNING_IDENTITY` 시크릿이 없으면 `-`로 ad-hoc 서명하고, README의 Gatekeeper 안내를 유지합니다. Developer ID·API 키 공증 배선과 하드 게이트는 시크릿 뒤에 준비돼 있습니다(PD-692). 실제 호스팅 러너 실행과 실기기 확인은 아직 미확인입니다.

- **preflight와 인증서 주입**: 두 macOS 워크플로는 빌드 전에 `node scripts/macos-signing.mjs setup`을 실행합니다. ad-hoc 모드에서는 모드만 기록하고 종료합니다. Developer ID 모드에서는 `APPLE_SIGNING_IDENTITY`가 `Developer ID Application:`으로 시작하는지, `APPLE_TEAM_ID`·`APPLE_API_KEY_ID`·`APPLE_API_ISSUER`의 형식, `APPLE_CERTIFICATE`(base64 PKCS#12)·`APPLE_CERTIFICATE_PASSWORD`·`APPLE_API_KEY`(PEM)가 있는지 검사하고, 임시 키체인에 인증서를 가져온 뒤 `security find-identity`와 `xcrun --find notarytool`·`stapler`로 서명 신분과 도구를 확인합니다. API 키 파일은 소유자 전용(0600)으로 쓰고 작업 뒤 `cleanup` 단계가 임시 키체인과 키 파일을 지웁니다. 시크릿 이름은 `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`이고 `release.yml`의 `full-gate`가 `ci-full.yml`에도 전달합니다. 값이나 키 파일 내용은 로그에 남기지 않습니다.
- **API 키 공증·DMG 자체 공증·staple**: Developer ID 모드에서는 빌드 뒤 `node scripts/macos-signing.mjs notarize --app <app> --dmg <dmg>`가 앱을 압축해 API 키로 공증하고 티켓을 staple한 뒤, `.dmg` 자체를 Developer ID로 서명하고 다시 API 키로 공증해 staple합니다. `xcrun notarytool submit` 결과 JSON의 상태가 `Accepted`가 아니면 종료 코드가 0이어도 실패하며, 이어서 `xcrun stapler validate`와 `spctl` Gatekeeper 평가를 앱과 `.dmg`에 실행합니다. `--dry-run`은 자격증명과 파일 존재를 확인한 뒤 실행할 명령 순서만 출력하고 아무 명령도 실행하지 않습니다. ad-hoc 모드에서 `notarize`를 직접 부르면 조용히 건너뛰지 않고 실패합니다.
- **검증 하드 게이트**: Developer ID 모드의 워크플로는 `scripts/verify-macos-bundle.mjs`와 `scripts/verify-quicklook-bundle.mjs`에 `--require-developer-id --team-id <team>`을 넘깁니다. 두 검증기는 Developer ID Application authority, Team ID 일치, 앱과 Quick Look 확장의 hardened runtime, 앱·`.dmg`의 stapler 티켓, `spctl` 평가, `.dmg` 자체 서명을 검사합니다. ad-hoc 경로는 플래그 없이 기존 검사만 합니다.
- **Quick Look·실기기 미확인**: Developer ID로 서명·공증한 뒤 중첩 Quick Look 확장과 공유 라이브러리 전환의 적재, 자격증명을 넣은 `publish=false` 빌드, 실제 공증·staple·`spctl` 통과, 실기기 Gatekeeper 첫 실행은 자격증명이 없어 미확인입니다(PD-692).

macOS에서 `.dmg`를 소스로 빌드하려면 다음과 같이 합니다.

```bash
cd crates/consorsoffice-desktop
npx --yes --ignore-scripts @tauri-apps/cli@2.12.4 build --bundles app,dmg   # target/release/bundle/dmg/ConsorsOffice_<version>_<arch>.dmg
```

#### Windows

Windows 릴리스는 설치 프로그램 `ConsorsOffice-windows-x64-setup.exe`(NSIS, 사용자 단위 설치, 관리자 권한 불필요)로 배포됩니다. Windows는 x64만 빌드·검증·배포하고 ARM64 빌드와 네이티브 ARM64 러너는 두지 않습니다(PD-707). 설치한 뒤 시작 메뉴에서 **ConsorsOffice**를 실행합니다. `ConsorsOffice.exe`는 Windows 내장 WebView2 런타임 위의 데스크톱 창(Tauri v2 셸, `crates/consorsoffice-desktop`)으로, WebUI가 실행 파일에 포함되어 있고 모든 명령을 프로세스 안에서 Rust 엔진으로 바로 처리합니다. 로컬 HTTP 서버, 브라우저, 네트워크 연결을 쓰지 않습니다. 저장하면 Windows 기본 저장 대화상자가 열립니다. 제거는 설정 > 앱 또는 시작 메뉴 폴더의 제거 프로그램으로 합니다. WebView2는 Windows 11과 최신 Windows 10에 기본 포함되어 있으며, 없을 때만 설치 프로그램이 런타임 부트스트래퍼를 내려받습니다. 설치 프로그램은 16개 확장자(`hwp`·`hwpx`·`hwt`·`hwtx`·`docx`·`dotx`·`odt`·`pages`·`xlsx`·`ods`·`pptx`·`ppsx`·`odp`·`eobase`·`eoboard`·`pdf`)를 연결하므로 더블클릭하면 실행 중인 앱의 새 창에서 파일이 열립니다(단일 인스턴스, PDF만 Viewer 역할). TXT, MD, CSV 같은 일반 텍스트 형식은 연결하지 않습니다. 저장은 임시 파일을 거쳐 이름을 바꾸는 방식으로 열었던 파일에 되쓰고, 그 사이 디스크에서 파일이 바뀌었으면 덮어쓰기 전에 묻습니다.

소스에서 설치 프로그램을 빌드하려면 Windows에서 MSVC Rust 툴체인 1.93+, Visual Studio Build Tools, Node.js가 필요합니다.

```powershell
cd crates/consorsoffice-desktop
npx --yes --ignore-scripts @tauri-apps/cli@2.12.4 build --bundles nsis   # target/release/bundle/nsis/ConsorsOffice_<version>_x64-setup.exe
```

**Windows 실기기 점검 절차(v0.4.5).** Windows 노트북에서는 아래 순서로 확인한다. 순서를 바꾸면 v0.2.1에서 v0.2.3으로 가는 자동 업데이트 확인이 성립하지 않는다.

1. **v0.2.1 자동 업데이트(v0.2.3).** v0.2.1 설치본을 설치하고, 첫 실행 전에 앱 데이터 폴더 `%APPDATA%\com.aquilaxk.consorsoffice\update-check.json`을 지운다(또는 `last_check`를 86,400초 넘게 지난 값으로 바꾼다). 업데이트 조회 대상인 공개 최신 릴리스가 v0.2.3이어야 한다. 앱을 실행해 업데이트 카드가 v0.2.3을 알리면 **설치하고 다시 시작**을 누르고, NSIS passive 설치(`/P /UPDATE /R`)와 v0.2.3 재시작을 확인한다. v0.2.1·v0.2.3·v0.3.0·v0.4.0·v0.4.1·v0.4.5는 같은 앱 식별자 `com.aquilaxk.consorsoffice`와 앱 데이터 폴더를 쓴다. 조회 쿨다운(`CHECK_INTERVAL_SECS = 86_400`, 시도 시각을 요청 전에 기록) 때문에 v0.4.5를 먼저 실행하면 같은 폴더의 최근 `last_check` 때문에 v0.4.5 첫 조회가 그 시각부터 24시간 막히고, v0.2.1을 건너뛰면 v0.2.3을 최신으로 보는 조건도 사라진다. v0.4.5를 먼저 실행한 뒤 다시 점검하려면 `%APPDATA%\com.aquilaxk.consorsoffice\update-check.json`을 지운다.
2. **v0.4.5 설치본 교체.** v0.2.3을 제거한 뒤(사용자 데이터는 남겨 두어도 된다) 최신 `verify-windows` CI 산출물 `consorsoffice-windows-installer-ci`의 `ConsorsOffice_0.4.5_x64-setup.exe`를 설치한다. 공개 릴리스 자산 이름은 `ConsorsOffice-windows-x64-setup.exe`이다. CI 번들 이름은 `ConsorsOffice_<version>_x64-setup.exe`이고, 버전 없는 CI 이름이나 구 제품 접두사 이름은 CI와 릴리스가 만들지 않는다. 설치 프로그램은 사용자 단위(`currentUser`) 설치이고 관리자 권한을 묻지 않는다.
3. **확장자 연결.** `tauri.conf.json`의 `bundle.fileAssociations`가 등록하는 16개 확장자 `hwp`·`hwpx`·`hwt`·`hwtx`·`docx`·`dotx`·`odt`·`pages`·`xlsx`·`ods`·`pptx`·`ppsx`·`odp`·`eobase`·`eoboard`·`pdf`를 확인한다(PDF만 Viewer, 나머지는 Editor). `HKCU\Software\Classes\.<확장자>`가 `ConsorsOffice.*` 클래스를 가리키고 `shell\open\command`에 `%LOCALAPPDATA%\ConsorsOffice\ConsorsOffice.exe`와 `%1`이 들어가는지, 더블클릭으로 실행 중 앱의 새 창에서 열리는지 본다. CI `verify-windows`와 릴리스 잡의 `smoke-windows-installer.ps1`은 같은 목록을 임시 사용자 환경에서 설치·제거하며 확인한다.
4. **메뉴 줄.** Windows에는 네이티브 메뉴 막대가 없고 페이지가 그리는 메뉴 줄이 창의 메뉴다. DOC·SHEET·SLIDE·Pages 창은 페이지 리본과 메뉴 줄(`#menu-bar`), PDF·BASE·BOARD·변환기·시작 창은 창 종류별 `.studio-menubar`, 임베드 한글 창은 편집기 자체 메뉴 줄(`#hwp-frame` 안 `#menu-bar`)이 보이는지 확인한다. `nativeMenu=1`은 macOS에서만 붙는다.
5. **창 복원·배율.** 창 크기·위치·최대화를 바꾸고 닫은 뒤 다시 열거나 업데이트 재시작 뒤에도 복원되는지 100%·125%·150% 디스플레이 배율에서 확인한다. 기록 파일은 `%APPDATA%\com.aquilaxk.consorsoffice\window-state.bin`이고 제목 표시줄 일부가 모니터 안에 있을 때만 저장한 위치를 재사용한다. 창 상태 계약은 PD-099·PD-138·PD-666·PD-894에 있고 `--smoke`는 이 기록을 읽지도 쓰지도 않는다. 혼합 배율의 보조 모니터로 창을 옮겼을 때 크기·글자·눈금자·대화상자가 번지거나 겹치지 않고 시트 격자 테두리와 캔버스 눈금이 선명한지도 본다.
6. **한글 PDF 검색·복사(번들 글꼴).** 한글 창에서 PDF로 내보낸 파일을 PDF 뷰어에서 열어 한글 글자를 검색·복사한다. 내보내기 글꼴 DB는 설치본에 내장된 편집기 woff2(`hwp-studio/fonts/NotoSansKR-Regular.woff2`)를 메모리에서 풀어 만든 Noto Sans KR을 먼저 싣고, PDF의 `/ToUnicode` 대응표로 검색·복사를 제공한다. 시스템에 한글 글꼴이 없는 환경은 스모크의 `bundled_font` 검사가 본다.
7. **서체 스타일 팝업(PD-368).** Pages 창 포맷 사이드바의 `서체 스타일` 팝업(`#pages-insp-face`)이 선택 글꼴 계열의 변형(가는체·폭좁은체 등)을 `list_font_styles` 응답으로 채우고, 변형을 고르면 `font`에 전체 이름과 `font_face`에 PostScript 이름이 들어가는지 확인한다. Windows에서 PostScript 이름으로 변형 글리프가 그려지는지는 실기기 확인 항목이다.
8. **한글 입력기(PD-294, PD-651).** BASE 데이터시트 칸을 골라 한글 입력기로 조합 입력을 시작하고, 확정한 값이 칸에 저장되는지 확인한다. 조합 시작 이벤트와 `keyCode 229`·`isComposing` 키가 첫 글자를 잃지 않고 편집 칸을 여는지가 기준이며, 조합 중 Enter는 컨트롤이 받는다. DOC·SHEET·HWP 임베드 창에서도 첫 글자, 조합 중 Enter·Backspace·방향키, 조합 중이 아닐 때의 `Ctrl`+단축키가 입력 보호와 확정을 지키는지 확인한다.
9. **Ctrl+Q 순차 종료.** 저장하지 않은 창을 둘 이상 열고 `Ctrl+Q`(한글 창에 포커스가 있어도 전달된다)를 눌러 창을 하나씩 저장 확인한 뒤 모두 닫으면 앱이 끝나는지 확인한다. 저장 확인에서 취소하면 큐가 멈추고 남은 창이 열린 채 남는지도 본다.
10. **로그오프·종료 차단(PD-191).** 저장하지 않은 창을 연 채 Windows 로그오프 또는 종료를 시작한다. 종료 화면에 `저장하지 않은 문서` 사유가 뜨고 앱의 저장 확인이 이어지는지, 취소하면 차단이 풀리고 앱이 남는지, 저장하지 않은 창이 없으면 막지 않고 종료되는지 확인한다.

**DPI·한글 입력기 검증 경계(PD-705).** CI 계약 시험은 장치 배율과 실제 입력기 없이 재현되는 부분만 고정한다. DPI는 `crates/consorsoffice-desktop/src/window_commands/tests.rs`의 125%·150% 논리 좌표 변환과 `scripts/webkit-dom/sheet.mjs`의 1.25·1.5·1.75·2·3배 격자 테두리, `crates/consorsoffice-app/ui/doc-runs-para.js`·`slide-guides.js`의 `devicePixelRatio` 캔버스 backing 계산을 본다. 한글 입력기는 `doc-ime.js` 조합 되돌리기, `sheet-input.js`·`base-cell-select.js`의 `compositionstart`·`keyCode 229`·`isComposing` 가드와 `workspace-session.js`·`apps/hwp-studio` 물리 키 정규화를 DOM 하니스로 본다. 호스팅 Windows 러너는 화면 배율과 한국어 입력기를 바꿀 수 없고 WebDriver `SendKeys`가 IME를 거치지 않으므로 100%·125%·150%·혼합 배율 모니터, 조합 창·캐럿·첫 글자·조합 Enter는 실기기 확인 항목으로 남긴다.

#### Linux

Linux 릴리스는 `ConsorsOffice-linux-x64.AppImage`, `ConsorsOffice-linux-x64.deb`, `ConsorsOffice-linux-x64.rpm`, `ConsorsOffice-linux-arm64.deb`로 배포됩니다. 배포판에 맞는 네이티브 패키지를 먼저 쓰세요. 한글 입력기(IME)와 WebKitGTK 런타임은 배포판이 제공하는 것을 쓸 때 가장 안정적이고, 패키지가 이를 의존성으로 선언합니다. Ubuntu·Debian은 `sudo apt install ./ConsorsOffice-linux-x64.deb`, Fedora는 `sudo dnf install ./ConsorsOffice-linux-x64.rpm`으로 설치합니다. arm64는 `.deb`만 만듭니다. AppImage는 설치가 필요 없지만(`chmod +x ConsorsOffice-linux-x64.AppImage` 뒤 실행, FUSE 2인 `libfuse2` 패키지 필요) 네이티브 패키지를 쓸 수 없을 때만 권장합니다. 일부 Wayland·IME 환경에서는 한영 전환이나 창 표시가 불안정할 수 있습니다. 패키지는 주요 문서 형식(HWP, HWPX, DOCX, ODT, XLSX, ODS, PPTX, ODP, PDF)을 다른 앱의 기본 프로그램을 가로채지 않고 "다음으로 열기" 대상으로 등록하며, Ubuntu 22.04에서 빌드하므로 glibc 2.35 이상과 WebKitGTK 4.1이 필요합니다. 내려받은 파일은 `sha256sum --check --ignore-missing SHA256SUMS.txt`로 확인합니다. Linux에서 소스로 패키지를 빌드하려면 Rust 1.93+, Node.js, `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libxdo-dev`, `librsvg2-dev`, `libssl-dev`, `patchelf`, `rpm`이 필요합니다.

```bash
cd crates/consorsoffice-desktop
npx --yes --ignore-scripts @tauri-apps/cli@2.12.4 build --bundles appimage,deb,rpm   # target/release/bundle/{appimage,deb,rpm}/
```

---

## 실행과 문서 열기

**개발자 전용 로컬 서버(`--serve`).** `--serve`는 일반 사용자에게 배포하지 않으며 어떤 릴리스 자산에도 포함되지 않습니다. 개발과 자동 검증(헤드리스 브라우저 UI 검증, CI 스모크)에만 쓰며, 설치형 앱은 네트워크 포트를 열지 않습니다. 소스 저장소에서 `cargo run -p consorsoffice-app -- --self-test`로 엔진 무결성을 검증하거나 `cargo run -p consorsoffice-app -- --serve 8787`로 `http://127.0.0.1:8787/` 루프백 WebUI를 열 수 있습니다. 전체 옵션은 `--help`로 확인합니다. 포트 없이 `--serve`를 실행하면 8787을 사용하고, 사용 중이면 8788~8800으로 대체합니다. 포트를 명시하면(`--serve 18787`) 해당 포트만 사용하며 쓸 수 없으면 실패합니다. 잘못된 포트, 알 수 없는 옵션, 파일 경로는 0이 아닌 종료 코드로 끝납니다. Host·Origin 검사, 연결 수·시간 제한, CSP는 개발 중 안전을 위해 그대로 유지합니다(PD-086).

**문서마다 개별 창.** 설치형 앱은 문서 하나를 창 하나로 엽니다. 인수 없이 실행하면 새 문서 8종(DOCX·한글·XLSX·PPTX·BASE·BOARD·PDF·변환기)·파일 열기·최근 문서가 있는 홈 허브(시작 창)가 뜨고, **파일 → 새 문서**·**열기…(`Ctrl+O`)**·끌어 놓기는 새 창에서 문서를 엽니다(이미 열린 파일은 그 창을 앞으로 가져옵니다). 홈 허브 창은 문서를 열어도 닫히지 않고 남으며, 문서 창을 닫아도 홈 허브와 다른 문서 창은 그대로입니다. 홈 허브 창을 닫아도 열린 문서 창은 남습니다. 창 제목은 `파일 이름 — ConsorsOffice`이며 저장하지 않은 변경이 있으면 `●`가 붙고, 닫을 때 저장 / 저장 안 함 / 취소를 묻습니다. 마지막 창을 닫으면 앱이 종료됩니다. 파일 경로는 Rust 쪽에만 있고 WebView에는 파일 이름과 바이트만 전달됩니다(PD-088, PD-1164). 개발 전용 `--serve`는 같은 모델을 브라우저 창(`window.open`)으로 흉내 냅니다.

WebUI에서는 **파일 → 열기…(`Ctrl+O`)** 또는 작업 영역에 파일을 끌어 놓아 DOCX/DOC/ODT/RTF/MD/TXT, HWP/HWPX/HWT/HWTX, XLSX/XLS/ODS/CSV/TSV, PPTX/PPT/PPSX/ODP, PDF, Pages(`.pages`, 읽기·실험적 쓰기 및 사본 내보내기 전용) 파일(최대 64 MiB)을 해당 모듈에서 열 수 있습니다. 탭 제목은 파일 이름이 되고 열기는 하나의 실행 취소 단위이며, 편집기 모델이 담지 못하는 항목(그림·도형·머리말·셀 서식 등)은 열기 후 알려 줍니다. 글자 서식(크기·글꼴·글자 색·형광펜·굵게·기울임·밑줄·취소선·위/아래 첨자)과 문단 앞/뒤 간격(`0..400pt`), 표 셀 내부 런 서식은 선택한 범위와 `DOC` 표 셀에 적용되며 `DOCX`·`ODT` 저장·열기에서 유지됩니다(`PD-357`). 변환기 패널에서는 편집기 텍스트 대신 선택한 원본 파일의 실제 바이트를 변환할 수도 있습니다.
