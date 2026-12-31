# 포맷 지원 범위

포맷별로 읽기, 쓰기, 왕복 보존, 경고만 내는 항목, 거부 상한을 정리한 표입니다. 근거는 코드 파일 경로와 [policy-decisions.md](policy-decisions.md)의 PD 항목입니다. 코드나 PD에서 확인하지 못한 칸은 "미확인"으로 두었습니다. 마지막 대조는 2026-12-01(`PD-415`)입니다.

용어는 다음처럼 씁니다.

- **왕복 보존**: 열고 같은 형식으로 저장했을 때 값과 서식이 남는 항목.
- **경고만 내는 항목**: 저장·열기를 거부하지 않고 빠진 것의 종류와 개수를 상태줄과 응답 `warnings`로 알리는 항목.
- **거부 상한**: 넘으면 파일 전체를 거부하는 한도(Fail-Closed). 거부 오류는 `ResourceBudgetExceeded` 등으로 돌아옵니다.

## 1. 모든 포맷에 공통인 상한

| 항목 | 값 | 근거 |
| :--- | :--- | :--- |
| 열기 원본 크기 | 64 MiB (한글 편집기 창 포함) | `convert_open.rs` `MAX_SOURCE_BYTES`, `windows.rs` `MAX_ENGINE_OPEN_BYTES`·`MAX_HWP_OPEN_BYTES`, PD-150, PD-177, PD-545 |
| IPC 본문 | 96 MiB | `http_server.rs` `MAX_IPC_HTTP_BODY_BYTES`, PD-177, PD-545 |
| 포맷 판별 입력 | 512 MiB | `lib.rs` `FormatDetector::MAX_PAYLOAD_BYTES` |
| 암호화 OOXML | OLE2 컨테이너 512 MiB, 복호화 평문 패키지 256 MiB, Agile spinCount 1,000,000회, EncryptionInfo 64 KiB. 한도 초과 오류는 원인과 한도를 문장에 적는다 | `ooxml_crypto.rs` `MAX_ENCRYPTED_CONTAINER_BYTES`·`MAX_ENCRYPTED_PLAINTEXT_BYTES`, PD-1185 |
| ZIP 컨테이너 | 항목 4,096개, 항목 하나 128 MiB, 합계 512 MiB, 압축비 100:1, 경로 순회·NUL·드라이브 문자 거부. 읽기는 `zip` 크레이트가 중앙 디렉터리를 읽고, 해제는 상한 있는 해제기로, 로컬·중앙 헤더 불일치·겹침·중복 경로·ZIP64·암호화·Store·Deflate 밖 방식은 래퍼가 거부 | `zip_policy.rs` `ZipSecurityPolicy::default`, `zip_codec.rs`, PD-269 |
| 문서 하나가 복원하는 바이트 | 256 MiB | `decode_budget.rs`, PD-175 |
| XML | `<!ENTITY`·`<!DOCTYPE`과 외부 DTD 거부(열기 전 검사와 읽기 어댑터 둘 다), 엔티티는 5종과 XML 1.0 글자의 숫자 참조만 풀기, 이벤트 600만·중첩 깊이 100만. 토큰화는 XML 읽기 크레이트가 하고 상한은 래퍼가 지킴 | `XmlSanitizer`, `xml_stream.rs`, PD-053, PD-196, PD-269 |
| OLE2 | 섹터 512·4,096바이트. FAT·DIFAT·MiniFAT·디렉터리 순환과 스트림 간 섹터 공유 거부, 디렉터리 항목 4,096개, HWP 레코드 524,288개, HWP 암호화·배포용 비트 거부 | `ole2_codec.rs`, `hwp_engine/hwp5.rs`, PD-053, PD-269, PD-957 |
| 저장 | 저장 전에 "다음에 여는 엔진이 받아들이는가"를 확인 | 엔진 `write_package` 재읽기, 셸 `save_verify.rs`, PD-109 |

## 2. 문서

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| DOCX | 본문, 글자 서식(위/아래 첨자·문자 간격·배율·위치·커닝·밑줄 모양/색·강조점 포함), 문단 간격·줄 간격 방식·테두리·음영·탭 정지·드롭 캡, 목록 수준·번호 형식, 다단·구역 나누기·줄 번호·워터마크·문서 속성, 표(병합·머리글 행 반복·셀 문단 정렬/줄 간격/글자 런 서식 포함), 그림(자르기·회전·텍스트 배치), 텍스트 상자 서식, 수식(`m:oMath`), 필드(`DATE`·`TIME`·`REF`·`PAGEREF`·`SEQ`)·책갈피, 사용자 지정 스타일, 머리글·바닥글, 각주·미주, 메모, 변경 추적 (`PD-183`, `PD-252`, `PD-357`, `PD-366`~`PD-376`, `PD-395`, `PD-401`, `PD-405`) | 있음. 필수 파트·`numbering.xml`·`docProps/core.xml`·`styles.xml` 포함 (`PD-071`, `PD-178`, `PD-357`, `PD-395`, `PD-401`) | 위 항목 전부: 글자·문단 확장 서식, `w:cols`·`w:tabs`·`w:pBdr`·`w:shd`·`w:framePr`·`w:lnNumType`·`w:customStyle`·`w:tblHeader`·`a:srcRect`·`a:xfrm rot`·`wp:anchor`·`m:oMath`·`v:shape`/`wps:spPr`·필드·책갈피·문서 속성·워터마크, 표 셀 런 서식(`cellParagraphs`, 수식 셀 `=` 제외), 좌·중·우 머리글, 각주·미주·메모·변경 추적, 같은 그림 한 번만 저장 (`PD-249`~`PD-252`, `PD-357`, `PD-395`, `PD-401`, `PD-405`), 미수정 OPC 보조 파트(스타일·번호 매기기·테마·글꼴 표·설정·`customXml/*`·미디어) 및 미수정 표·셀 서식 원문 보존 (`PD-960`) | 구역마다 다른 머리말은 첫 구역 것만 가져옴 (`PD-264`). 편집기 모델이 담지 못하는 항목과 범위 밖 표 셀 서식은 열기·저장 시 알림 (`PD-075`, `PD-357`) | 공통 상한. 필드/책갈피·수식 중첩·워터마크 길이·속성 바이트·스타일 개수별 상한 초과 시 거부 또는 경계 정리 (`rich_word_features.rs`, `rich_word_blocks.rs`). 패키지 보존 상한: 보조 패키지 16 MiB/1,024항목·본문 XML 8 MiB·단일 표 512 KiB/깊이 48 초과 시 거부 (`docx_patcher.rs`, `PD-960`) |
| ODT | 본문, 글자 서식(위/아래 첨자·자간·배율·위치·커닝 포함), 문단 간격·줄 간격 방식, 목록, 표(셀 문단 정렬/줄 간격/런 포함), 그림, 각주·미주, 메모, 변경 추적 (`doc_engine/odt/`, `PD-252`, `PD-178`, `PD-357`, `PD-366`~`PD-372`, `PD-956`) | 있음(`doc_engine/odt/`). `text:list`, 구역 단 `text:section` (`PD-178`, `PD-264`, `PD-357`) | DOCX 핵심 서식(표 셀 런 서식 `cellParagraphs`·문단 간격·줄 간격 방식·자간·위/아래 첨자 포함, `PD-252`, `PD-357`, `PD-366`~`PD-372`), 구역 단 (`PD-264`) | 수식 셀(`=`) 등 비대상 표 셀 서식 경계 경고 (`PD-357`). 필드·책갈피·표 머리글 행은 ODT 쓰기 미지원 | 공통 상한 및 PD-262 구조적 XML 예산(암호화 매니페스트 UTF-8/UTF-16 거부, 셀 반복·각주·메모·문단·그림 상한, `doc_engine/odt/mod.rs`) |
| RTF | 글자 서식(자간 `\expndtw`·배율 `\charscalex`·위치 `\up`/`\dn`·커닝 `\kerning` 포함), 줄 간격 방식(`\sl`·`\slmult`), 정렬, 목록(`\listtable`), 표. 코드 페이지 874·1250~1258·932·936·949·950, `\fcharset` 글꼴별 페이지 (`doc_engine/rtf/`, `PD-178`, `PD-182`, `PD-366`, `PD-367`, `PD-372`, `PD-956`) | 있음(`doc_engine/rtf/write.rs`) | 글자 서식(자간·배율·위치·커닝 포함)·줄 간격 방식·정렬·제목·목록 (`PD-366`, `PD-367`, `PD-372`). 세부는 미확인 | 표가 없는 코드 페이지는 한 번 경고하고 U+FFFD로 표시, 짝 없는 바이트는 개수를 경고 (`PD-182`). 저장할 때 메모·변경 추적 개수를 알림 (`PD-264`) | 그룹 중첩 256단계 (`doc_engine/rtf/read.rs`). 공통 상한 |

## 3. 한글

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| HWP 5.0 OLE2 | 편집기(rhwp)가 엽니다. 암호 문서는 암호를 물은 뒤 열고 열 때 입력한 암호는 편집기 세션 메모리에만 두어 현재 암호 확인에 쓰고 파일·로그·설정에 저장하지 않습니다 (PD-100, PD-1115). 엔진 `Hwp5Codec`는 HWP 5.0 규격 구조가 아니라 자체 구조라 변환 용도입니다 (PD-178) | 편집기가 저장합니다. 변환기의 `.hwp` 대상은 엔진이 HWPX를 쓰고 셸이 rhwp로 HWP를 직렬화해 다시 열어 쪽이 있는지 확인한 뒤 내보냅니다. 셸이 없는 `--serve`는 `.hwp` 대상을 거부합니다 (PD-178). 보안 ▸ 문서 암호 설정·변경으로 정한 암호는 HWP5 EncryptVersion 4·HWPX ODF AES-256-CBC로 보호 저장하고 보안 수준 보통은 AES-128-CBC·높음은 AES-256-CBC로 쓰며 같은 암호로 다시 열어 확인합니다 (PD-396, PD-461, PD-1115) | 편집기 엔진이 맡습니다. 항목별 보존 범위는 미확인 | 엔진 컨테이너가 남는 `.hwt`는 `limited`와 사유를 보고하고 "호환성 제한"으로 보입니다 (PD-178). 열 때 입력한 암호가 있는 문서는 원본을 덮어쓰지 않고 암호 없이 저장하기 전에 묻습니다 (PD-120). 문서 암호 설정·변경으로 정한 암호는 함께 저장하고 암호 없이 열리지 않는지 확인하며 미리보기 그림을 넣지 않습니다 (PD-396, PD-461) | 편집기 64 MiB, 변환기 원본 64 MiB, 변환 대상 HWPX 50 MiB (PD-178). 엔진은 암호화(`0x02`)·배포용(`0x04`) 문서를 거부, DocInfo와 BodyText 해제 합계 256 MiB (PD-053, PD-175) |
| HWPX KS X 6101 | 편집기(`rhwp 0.9.3`, `PD-403`)와 엔진 리더(`hwp_engine/hwpx_rich.rs`). 도형 글상자·묶음 개체·글맵시·캡션, 수식(`$$LaTeX$$`), 표 셀 안 그림, 각주·미주, 줄 간격 방식·자간·배율·위치·커닝·밑줄 모양/색·강조점 (`PD-247`, `PD-366`, `PD-367`, `PD-372`, `PD-379`), 변경 추적·메모·누름틀·사용자 지정 스타일·문단 테두리/음영 (`PD-960`) | 있음. 편집기, 엔진 `HwpxCodec::pack_rich` | 다단계 목록·번호 서식 (`PD-234`), 표 병합 (`PD-117`), 줄 간격 방식·자간·배율·위치·커닝·밑줄 모양/색·강조점 (`PD-366`, `PD-367`, `PD-372`, `PD-379`), 같은 그림 한 번만 저장 (`PD-184`), 첫 쪽 미리보기 그림 (`PD-132`), KS X 6101 변경 추적·메모·누름틀·첫 쪽 머리글/바닥글·문단 테두리/음영·사용자 지정 스타일 및 미수정 XML·보조 파트 보존 (`PD-960`) | 글이 없는 도형은 가져오지 않는다고 한 번 경고 (`PD-247`). 저장할 때 메모·변경 추적·첫 쪽 머리글·바닥글 개수를 알림 (`PD-264`) | 도형 하위 목록 중첩 16단계, 수식 스크립트 64 KiB·중첩 64단계, 그림 256개·단일 32 MiB·합계 128 MiB, 각주 표식 10,000개 (`PD-247`). 편집기 64 MiB. 패키지 보존 상한: 보조 파트 16 MiB·본문 XML 8 MiB·XML 중첩 32단계 초과 시 거부 (`hwpx_patcher.rs`, `PD-960`) |

## 4. 시트

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| XLSX | 값, 수식, 셀 서식(텍스트 방향 `-90°..90°` 회전·이름 있는 셀 스타일 `cellStyles`/`cellStyleXfs` 포함), 표, 필터, 이름, 보호, 하이퍼링크, 조건부 서식·유효성, 차트 10종(도넛·방사형·거품·주식·콤보 포함), 스파크라인(`x14:sparklineGroups`) 및 미지원 `<ext>` 보존, 피벗, 슬라이서, 부동 그림, 메모, 1904 날짜 체계 (`PD-089`~`PD-263`, `PD-356`, `PD-402`, `PD-404`, `PD-406`, `PD-414`, `PD-415`) | 있음. 수식 캐시 값과 `fullCalcOnLoad` 기록 (`PD-071`) | 위 항목 전부와 셀 타입(`CellValueKind`), 슬라이서 파트, 셀별 글꼴 패밀리, 텍스트 회전 `textRotation`, `cellStyles`/`cellStyleXfs`, `x14:sparklineGroups`, 확인란·다중 선택 목록의 종류(`extLst` 확장) (`PD-241`, `PD-244`, `PD-356`, `PD-402`, `PD-404`, `PD-406`, `PD-204`) | 피벗 계산 필드·날짜 묶음 필드는 저장하지 않고 개수를 알림 (`PD-263`). 열 때 거부된 차트·피벗·한도 초과 스파크라인·지원하지 않는 규칙 개수를 알림 (`PD-263`, `PD-406`, `PD-171`) | 시트 항목 1,024개 (읽기·쓰기 모두), 공유 문자열·수식 사본을 합친 해제 예산 256 MiB (`PD-175`), 셀 스타일 1,000개 (`PD-404`), 시트당 스파크라인 그룹 1,024·스파크라인 100,000·보존 `<ext>` 32개/256 KiB (`PD-406`). `r` 없는 셀·범위 밖 행열은 거부 (`PD-178`) |
| XLS | BIFF8. 다중 시트, 서식, 링크 (PD-149, PD-235, PD-223) | 있음. 화면 저장은 수식을 계산값으로 저장하고 개수를 알림(`convert_structured_encode.rs`). 코덱은 지원 토큰 집합(함수 28개 등)의 수식만 `rgce`로 쓰고 그 밖은 셀 위치와 함께 거부 (PD-178) | 값, 시트 이름, 글자·채움 색 (PD-227, PD-235). 수식은 위 경로에 따라 값이 됨 | 차트·그림·메모·피벗·슬라이서 개수와 병합·틀 고정·조건부 서식·데이터 유효성 규칙은 저장하지 않았다고 알림 (`convert_structured_encode.rs`, PD-171, PD-263). 시트 이름을 31자 등 규칙에 맞게 바꾸면 알림 (PD-156) | 수식 레코드 8,224바이트 초과 거부 (PD-156), 해제 예산 256 MiB (PD-175) |
| ODS | 값, 수식, 서식(텍스트 방향 `-90°..90°` 회전·명명 셀 스타일 `<office:styles>` 포함), 스파크라인(`<calcext:sparkline-groups>`), 표(데이터베이스 범위), 필터, 조건부 서식, 데이터 유효성(확인란·다중 선택 목록은 일반 목록으로 읽음), 보호, 이름, 1904 날짜 체계 (PD-224, PD-226, PD-171, PD-204, PD-263, PD-356) | 있음 | 위 항목과 `style:rotation-angle` 텍스트 회전, 명명 셀 스타일, `<calcext:sparkline-groups>` 스파크라인 (PD-171, PD-204, PD-224, PD-226, PD-263, PD-356) | 차트·그림·메모·피벗·슬라이서 개수를 저장하지 않았다고 알림 (PD-263). 열 때 한도 초과·손상 스파크라인 개수를 알림 | 셀 200,000개, 행 1,048,575, 열 16,383 (`odf_hwpx_codecs.rs`의 `OdfCodec::MAX_CELLS`·`MAX_ROWS`·`MAX_COLS`), 셀 스타일 1,000개, 시트당 스파크라인 그룹 1,024·스파크라인 100,000, 반복 행·열이 만드는 복사본은 해제 예산에서 차감 (PD-175) |
| CSV, TSV | RFC 4180. UTF-8, UTF-16(BOM), CP949 (PD-158) | 있음. UTF-8 BOM을 붙이고 첫 시트만 계산값으로 씁니다 (PD-149) | 값만. 수식·서식·열 너비는 남지 않음 (PD-149) | 둘째 시트부터 빠진 시트 이름과 수, 범위 밖 셀 개수, 차트·그림·메모·피벗 개수 (PD-149, PD-263) | 1,000,000행 × 16,384열, 격자 2,000,000셀 초과는 잘라 쓰지 않고 거부 (`csv_markdown_codecs.rs`, PD-149) |

XLSX·XLS·ODS의 읽기·쓰기는 엔진 자체 코덱입니다. 읽기 크레이트는 값·수식·서식 일부만 읽고, 이 표의 왕복 보존 항목 중 조건부 서식·유효성·슬라이서·차트 읽기·메모·시트 보호·화면 설정은 읽지 않으며 시트 전체를 한 덩어리 `Range`로 할당합니다. 그래서 코덱을 크레이트로 바꾸지 않았고, 대조표와 이유는 PD-269(2단계)에 있습니다.

HWP 5.0·HWPX의 읽기와 쓰기도 엔진 자체 코덱입니다. 편집기 파서를 같은 프로세스에서 열면 상한이 모자랍니다. 4바이트 빈 레코드 6천 7백만 개가 든 2.6 MB HWP 파일이 상주 메모리 4.3 GB를 씁니다. 엔진 상한 안인 문단 20만 개의 HWP는 쪽 배치까지 60초가 넘게 걸립니다. 압축비 100:1 안인 1 MB HWPX는 34초가 걸립니다. 편집기가 쓰는 OLE2 컨테이너 크레이트는 두 스트림이 같은 섹터를 가리키는 파일도 그대로 읽습니다. 엔진 `Hwp5Codec`의 구조와 `RichDocument`에 대응하는 편집기 모델도 없습니다. 그래서 교체를 보류했고, 합격선 시험은 `hwp_reader_boundary_pd269.rs`, 대조표와 실측은 PD-269(5단계)에 있습니다.

## 5. 슬라이드

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PPTX, PPSX | 좌표 기반 개체 모델: 글상자, 도형 6종, PNG·JPEG 그림(자르기 `a:srcRect` 포함), 오디오·비디오(`a:videoFile`·`a:audioFile`·`p14:media`), 표(병합 `gridSpan`·`rowSpan`·`hMerge`·`vMerge`), 차트 10종, 워드아트(`a:prstTxWarp`·`a:rPr` 윤곽선/그림자/반사/네온), 수식(`a14:m`·대체 그림), 발표자 노트, 마스터 레이아웃 5종, 전환 52종(`p:transition`: ECMA-376 클래식·`p14:*`·`p15:prstTrans`·`p159:morph`, 방향 `dir`, 자동 넘김 `advTm`·`advClick`, `PD-1104`), 사용자 지정 크기(`p:sldSz`), 안내선(`p:guideLst`), 쇼 설정(`p:showPr`), 글꼴 `a:latin`·`a:ea`, 테마 색 구성표 `a:clrScheme`, 그룹(`p:grpSp`), 회전·대칭, 대시·그림자, 문단 서식, 배경(`p:bg`), 날짜·바닥글·번호, 유인물 머리글·바닥글(`p:handoutMaster`), `show="0"`, 애니메이션(`p:timing`, 이동 경로 `p:animMotion`, 트리거 `interactiveSeq`) (`PD-257`, `PD-394`, `PD-398`, `PD-402`, `PD-404`, `PD-408`, `PD-434`) | 있음. 테마·`p:clrMap`·노트 슬라이드·유인물 마스터·미디어 부품 포함 (`PD-071`, `PD-404`, `PD-408`, `PD-434`). `.ppsx`는 슬라이드쇼 콘텐츠 유형을 보존 | 위 개체와 노트, 유인물 머리글·바닥글, 전환, 크기·안내선, 표 병합, 자르기, 미디어, 워드아트, 수식, 이동 경로·트리거 (`PD-257`, `PD-394`, `PD-398`, `PD-402`, `PD-404`, `PD-408`, `PD-434`). 첫 쪽 미리보기 그림 (`PD-239`) | 3차원 회전, 애니메이션 소리, 지원하지 않는 프리셋 애니메이션·외부 링크 미디어·한도 초과 수식/경로(읽을 때 버리고 미디어는 `mediaDropped`로 알림), 마스터 배경과 마스터 바닥글 위치, 그룹 자체의 회전(구성원에 풀어 읽음)은 모델에 없음 (`PD-257`, `PD-394`, `PD-404`, `PD-408`) | 슬라이드 2,000장, 슬라이드당 개체 256개, 덱 전체 8,192개, 표 64×32, 차트 16계열 × 512점, 그림 합계 128 MiB (`PD-257`). 슬라이드당 효과 256·그룹 64(중첩 8)·애니메이션 256 (`PD-394`), 미디어 파일당 8 MiB·덱 합계 10 MiB (`PD-404`), 수식 덱 2,000개·이동 경로 명령 256개/8,192자 (`PD-408`) |
| ODP | PPTX와 같은 핵심 모델 (`slide_engine/odp/rich.rs`, `PD-257`). 확장은 `draw:g`, `draw:transform`, `style:mirror`·`draw:mirror-*`, `draw:stroke-dash`, `draw:shadow-*`, `text:list`·문단 스타일, 페이지 채우기와 `presentation:visibility`, `date-time`·`footer`·`page-number` 틀, 유인물 머리글·바닥글(`settings.xml`), `anim:par` (`PD-394`, `PD-434`), 전환 52종과 `presentation:duration` (`PD-398`, `PD-1104`), 쪽 크기·표 병합 (`PD-402`), 내장 미디어 `draw:plugin` (`PD-404`), 이동 경로 `anim:animateMotion`·`svg:path`, 트리거 `presentation:node-type="interactive-sequence"`, 워드아트 효과(`drawooo:fontwork-*`·`loext:glow-text-*`·`eo:text-*`), 수식(`eo:omml`·대체 그림 `eo:omml-fallback`) (`PD-1109`), 구역 `loext:section-list`와 `settings.xml` `EoSections`, 전환 소리 이름 `EoSoundNames`, 숨긴 개체 `draw:display="none"` (`PD-1111`) | 있음 | PPTX와 같은 핵심 항목과 유인물 머리글·바닥글·크기·표 병합·내장 미디어·이동 경로·트리거·워드아트 효과·수식·구역·전환 소리 이름 (`PD-257`, `PD-402`, `PD-404`, `PD-434`, `PD-1109`, `PD-1111`) | 워드아트 글자 채우기·3D 돌출은 ODP에 쓰지 않고 저장 경고(`odp_unsaved_extras_warnings`)로 알림 (`PD-1109`). 숨긴 개체는 표준 속성이 없어 `draw:display="none"`(비표준)으로 저장하고 다른 프로그램에서 보일 수 있다고 경고한다(`PD-1111`). 수식은 ODF에 인라인 OMML 자리가 없어 `eo:omml` 확장으로 보존하며 다른 뷰어에는 선형 글로 보인다. `eo:deck-settings` 확장은 다른 프로그램이 무시하며 참조 앱이 다시 쓰면 `EoSections`·`EoSoundNames`가 사라진다(구역은 `loext:section-list`로 남고 소리 이름은 부품 파일 이름으로 돌아간다, `PD-1111`). 글꼴 이름·쇼 반복·색 구성표·안내선·그림 자르기는 ODP 미저장 (`PD-398`, `PD-402`) | PPTX와 같음 (`PD-257`, `PD-404`) |

## 6. PDF

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PDF ISO 32000 | PDF 스튜디오가 원본 객체를 보존하며 엽니다(셸 워커 프로세스, PD-170). 엔진은 텍스트·구조 읽기(리드백, PD-248). AES-256(`V=5, R=6`) 암호 PDF는 열 때 암호를 물어 복호화 사본으로 편집하고(`office-password.js`, `convert_password.rs`, PD-425, PD-472), 셸 워커는 암호화 PDF를 직접 열지 않아 `pdf_edit_inspect.rs`가 거부하며 RC4·AES-128(`V<5`·`V=4`) 등 지원 외 암호화는 거부합니다 | 엔진 `PdfSerializer`(`%PDF-1.4`)와 슬라이드·시트 벡터 PDF. 객체·사전·상호참조 표는 PDF 쓰기 크레이트가 쓰고 같은 입력은 어느 운영체제에서나 같은 바이트입니다 (PD-269). 셸이 한글 문서의 쪽 SVG를 검색 가능한 PDF로 내보냅니다 (PD-101, PD-257, PD-254). 편집·변환 저장에 암호를 설정하면 ISO 32000-2 AES-256로 암호화합니다 (PD-472) | 그림·글꼴·배치, `http`·`https`·`mailto` 링크, 북마크, 대화형 양식, 텍스트 마크업·메모, FreeText·Ink·Stamp·Square·Circle·Line·Polygon·FileAttachment 주석, 숨긴 레이어, 쪽 레이블, 첨부 파일, XMP (PD-170, PD-245, PD-266, PD-337). 단일 원본 전체 쪽 순서 저장 시 증분 저장으로 `/StructTreeRoot` 태그 구조 트리와 `/FT /Sig` 전자서명 필드·원본 `/ByteRange` 접두부(`0..orig.len()`)도 보존 (PD-349) | 쪽 삭제·복제·재배열·병합·분할·비호환 XRef 폴백에서는 서명 필드·태그 구조 트리를 저장하지 못하고 알림(쪽 위젯 없는 `/Perms`·`/SigFlags`·필드 트리 서명도 알림). 서명 문서 편집 시 `/DocMDP P=1` 잠금·시각 변경 경고, 손상된 `/Lock`·`/DocMDP`·`/FieldMDP` 잠금은 Fail-Closed로 수정 잠금 경고, 문서 스크립트·`/Collection`·지원 외 주석(Caret·PolyLine·Sound 등)·대체 레이어 구성은 재작성 시 제외·알림(서명 문서에서는 서명 무결성을 위해 카탈로그 유지 경고). 합친 파일의 쪽 레이블은 파일마다 다시 시작, 답글 주석의 `/IRT` 연결은 끊김 (PD-266, PD-337, PD-349) | 원본 64 MiB, 세션 256 MiB·원본 64개, 객체 1,000,000개, 쪽 5,000, 쪽 트리 깊이 64, 스트림 압축 해제 256 MiB(합계 1 GiB), 출력 256 MiB, 주석 쪽당 2,048·합계 16,384, 작업 마감 60초, 워커 메모리 1.5 GiB (`pdf_edit_budget.rs`). 내보내기는 2,000쪽·쪽당 SVG 64 MiB·합계 512 MiB (PD-101). PD-266 상한: 노드 65,536·옮길 노드 합계 1,000,000·첨부 1,024·쪽 레이블 범위 8,192·XMP 2 MiB. 증분 저장 XRef `/Prev` 체인 깊이 128단계·스트림 16 MiB (`PD-349`). 엔진 읽기(자체 스캐너, 같은 프로세스): 객체 65,536개, 스트림 하나 16 MiB·합계 32 MiB 해제, 쪽 트리 깊이 64·노드 4,096 (PD-269 12항) |

## 7. 그 밖의 포맷

| 포맷 | 읽기 | 쓰기 | 왕복 보존 | 경고만 내는 항목 | 거부 상한 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Pages | `pgx2` 코어 엔진(`pages_engine`, `PD-954`)으로 본문, 글자·문단 서식(오른쪽 들여쓰기·줄 간격 방식·자간·문단 앞/뒤 간격 포함), 제목 1~6, 목록, 표(열 너비·셀 채우기·RLE 테두리 포함), 그림, 각주·미주, 머리글·바닥글, 여백·가로 용지 방향, 하이퍼링크, 변경 추적, 방정식, 차트, `.iwpv2` 암호화 문서(열기 암호 입력 시 PBKDF2 1,000,000회 상한 내 복호화, 미입력 시 Fail-Closed 거부) 및 구형 `'09` `index.xml`/`index.xml.gz` 패키지를 가져옵니다 (`PD-087`, `PD-157`, `PD-240`, `PD-355`, `PD-366`, `PD-367`, `PD-954`) | `pgx2` 엔진 기반 Stored ZIP 쓰기·비파괴 패키지 보존·`.pages/` 패키지 디렉터리 원자적 쓰기·1쪽 미리보기 JPEG(`preview.jpg`, `QuickLook/Thumbnail.jpg`)·직접 PDF 1.7 내보내기를 지원합니다. 표(열 너비·셀 채우기·RLE 테두리)·그림·다단계 목록·제목 1~6·하이퍼링크·확장 서식(자간·줄 간격 방식·문단 앞/뒤 간격 포함)·오른쪽 들여쓰기·가로 방향·다단·여백·머리글/바닥글까지 씁니다 (`pages_engine`, `PD-162`, `PD-246`, `PD-355`, `PD-366`, `PD-367`, `PD-954`). 원본 제자리 덮어쓰기는 거부(`inPlace: false`)하며 실험 쓰기 게이트 아래 커스텀 쓰기(`pages_engine/write.rs`)는 유지보수 동결 상태입니다 (`PD-960`) | 열기→저장 반복에서 머리글·바닥글 부록 문단이 늘지 않도록 표지(`frame_copy`)를 답니다 (`PD-264`). 제목 1~6·표 열 너비·셀 채우기·테두리 RLE·여백·가로 방향·머리말/꼬리말·줄 간격 방식·자간·문단 앞/뒤 간격 왕복 및 미수정 IWA 구성 요소 보존 (`PD-355`, `PD-366`, `PD-367`, `PD-954`) | 지원하지 않는 요소(글자 배율·위치·커닝·미지원 테두리 선종 등)는 종류와 개수를 경고하고 건너뜀 (`PD-087`, `PD-115`, `PD-355`, `PD-357`, `PD-372`). 저장에서 빠진 요소·서식 개수를 알림 (`PD-162`) | ZIP 항목 4,096개·압축비 100:1, PBKDF2 반복 1,000,000회, 이미지 64,000,000화소, IWA 청크 해제 1 MiB, 파일 64 MiB, 문서 256 MiB, 레코드 1,000,000개, protobuf 깊이 32·메시지당 필드 65,536, 표 행 10,000·열 256·셀 4,000,000·테이블 RLE 레이어 `20,514` 및 타일/셀 `TableBudget`, 문단 200,000 (`PD-087`, `PD-262`, `PD-355`, `PD-954`) |
| `.eobase` | BASE 편집 패키지. 표·필드·관계·수식·보기 설정 (PD-265) 및 CSV/TSV/XLSX 표 가져오기 (`base-import.js`, `convert_document_format` `decode`, PD-357) | 있음. 쓴 바이트를 같은 읽기로 다시 확인한 뒤에만 돌려줌 | 모델 전체(표 유형·관계·수식·보기). XLSX·CSV·TSV는 내보내기 및 `파일 ▸ 가져오기…`로 새 테이블·추가·덮어쓰기 모드로 가져올 수 있으며 CSV 수식 중화(음수 리터럴 보존) 적용 (PD-265, PD-357) | 패키지 불일치는 파일 전체를 거부. 가져오기는 엔진 디코더 잘림 경고가 있거나 일치 열이 없으면 거부(Fail-Closed) | 패키지 64 MiB, `model.json` 12 MiB, `manifest.json` 256 KiB, 압축 해제 합계 32 MiB, 파트 515개, JSON 중첩 32단계·중복 키 거부 (`native_package.rs`, PD-265). 표 가져오기 상한: 파일 10 MiB, 레코드 10,000건, 필드 64개, 시트 64개, 머리글 128자, 셀 8,192자, UTF-8·NUL 바이트 차단 (PD-357) |
| `.eoboard` | BOARD 편집 패키지. 도형·글·그림(`media/`의 PNG·JPEG)·차트·연결선·선택 스타일 (PD-265, PD-357) | 있음. 64 MiB를 넘는 보드는 저장을 거부 | 노드·연결선 전체(스타일 막대 및 다중 노드·연결선 클립보드 편집 포함, PD-265, PD-357). PDF는 내보내기 (PD-265) | 없음. 노드 하나라도 틀리면 파일 전체를 거부. 스냅샷 복원만 틀린 항목을 건너뛰고 개수를 알림 | `.eobase`와 같음. 그림 파트 512개, 그림 화소 5천만 이하, 노드 512개·연결선 1,024개 상한 (PD-265, PD-357) |

## 8. 파일 형식·MIME·연결 계약

| 범위 | 계약 | 근거 |
| :--- | :--- | :--- |
| 엔진 형식 목록 | `DocumentFormat::ALL` 20종과 실험적 쓰기 Pages, `.eobase`/`.eoboard` 편집 패키지. `from_extension`은 서식·매크로 변형(`dotx`·`docm`·`dotm`·`xltx`·`xlsm`·`xltm`·`potx`·`pptm`·`potm`·`markdown`·`template`)을 대응 형식으로 받습니다 | `crates/consorsoffice-formats/src/lib.rs` `DocumentFormat::{ALL,extension,from_extension}`, `native_package.rs` `PackageKind` |
| 열기·저장 필터 | 열기 대화상자 필터 26개 확장자와 `WindowKind::for_extension`, WebUI `SUPPORTED_EXTENSIONS`·`PACKAGE_EXTENSIONS`·`EXTENSION_KINDS`가 같은 목록입니다. 저장 대화상자는 저장 요청의 확장자 하나를 필터로 겁니다 | `window_commands.rs` `OPEN_DIALOG_EXTENSIONS`, `windows.rs`, `ui/file-open.js`, `ui/window-bridge.js`, `main.rs` `pick_save_path` |
| OS 파일 연결 | `bundle.fileAssociations` 16개 확장자(`PDF`만 Viewer, 나머지는 Editor, 모두 Alternate)와 Linux `.desktop` `MimeType=` 16종이 같습니다. HWP·HWPX는 자체 UTI와 외부 UTI를 따로 선언합니다 | `crates/consorsoffice-desktop/{tauri.conf.json,linux/consorsoffice.desktop}`, `scripts/desktop-file-associations.mjs` `REQUIRED_ASSOCIATIONS`·`REQUIRED_MIME_TYPES`·`REQUIRED_UTIS` |
| HTTP 정적 MIME | WebUI 자산(`html`·`css`·`js`·`svg`·`woff2`)과 편집기 번들(`html`·`js`·`mjs`·`css`·`wasm`·`woff2`·`json`·`txt`·`svg`·`png`·`ico`)을 확장자별 MIME로 서빙하고 두 경로 모두 `X-Content-Type-Options: nosniff`를 붙입니다 | `webui_assets.rs`, `hwp_bundle.rs` `content_type_for`, `http_server.rs` |
| 형식 판별 | 빈 입력, 512 MiB 초과, 미지원 확장자, 컨테이너 서명 불일치를 Fail-Closed로 거부합니다. ZIP(`PK\x03\x04`), OLE2(`\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1`), PDF(`%PDF-`), RTF(`{\rtf`)와 UTF-8 텍스트 판별을 씁니다 | `crates/consorsoffice-formats/src/lib.rs` `FormatDetector::{MAX_PAYLOAD_BYTES,detect,verify_magic_for_format}` |
| 슬라이드 미디어 | 허용 6종(`mp4`·`m4v`·`mov`·`mp3`·`m4a`·`wav`)의 확장자·MIME·매직 바이트가 라이브러리와 UI 선택기에서 같습니다 | `rich_slide_media.rs` `MediaFormat`, `ui/index.html` |

계약 시험은 `scripts/test-mime-filetype-contract.mjs`이며(`PD-858`), 위 목록이 갈라지면 위생·Node 시험에서 실패합니다.

## 9. 이 문서에서 미확인으로 남긴 것

- ODT의 포맷별 개수·크기 상한과 DOCX·RTF의 일반 문단 수 상한은 공통 상한 및 표에 적은 개별 기능 상한(`rich_word_*`, `doc_engine/{mod,odt/mod,rtf/read}.rs`) 외에 코드에서 확인하지 못했습니다.
- HWP 5.0 편집기의 항목별 왕복 보존 범위는 rhwp 엔진이 정하며 이 저장소에서 목록으로 확인하지 못했습니다.
- ODT의 "경고만 내는 항목" 전체 목록은 PD에서 포맷별로 적힌 것을 찾지 못했습니다(ODP 미지원 요소 경고는 `PD-408`).
- XLSX의 셀 수 상한은 `xlsx_*` 모듈에서 확인하지 못했습니다.
- 외부 프로그램이 만든 실제 파일의 호환성은 측정하지 않았습니다([performance.md](performance.md)의 "비교의 한계").
