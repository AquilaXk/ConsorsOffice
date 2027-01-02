import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  KNOWN_VACANT_PD_NUMBERS,
  POLICY_REL,
  checkPolicyDecisions,
  parsePolicyDecisions,
  policyDecisionStats,
} from "./policy-decisions-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function withFixture(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-policy-contract-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const validPolicy = `# Policy Decisions

## 기록 형식 (Entry Format)

## 초기 기록 (PD-067 이전, Swift 시기)

### 1. 초기 예시

- **Decision**: 초기 항목입니다.

## PD-067. 예시 하나

- **Decision (\`PD-067\`)** 첫 결정입니다.

## PD-068. 예시 둘

- **Decision (\`PD-068\`)** 둘째 결정입니다.
`;

function fixtureProblems(policy, extraFiles = { "README.md": "See docs/policy-decisions.md and PD-067.\n" }) {
  const files = {
    [POLICY_REL]: policy,
    ...extraFiles,
  };
  return withFixture(files, (dir) =>
    checkPolicyDecisions(dir, { trackedFiles: Object.keys(files) })
  );
}

test("the repository policy decisions pass the contract and keep the repaired numbering", () => {
  assert.deepEqual(checkPolicyDecisions(REPO), []);
  const stats = policyDecisionStats(REPO);
  assert.equal(stats.duplicates, 0);
  assert.equal(stats.max, 1228);
  assert.ok(stats.sections >= 998);
  assert.deepEqual(stats.vacant, [...KNOWN_VACANT_PD_NUMBERS].sort((a, b) => a - b));
  const policy = fs.readFileSync(path.join(REPO, ...POLICY_REL.split("/")), "utf8");
  const { sections, legacyIds } = parsePolicyDecisions(policy);
  const byNumber = new Map(sections.map((section) => [section.number, section]));
  assert.match(byNumber.get(1002).title, /^DOC 페이지 설정 대화상자 3탭/);
  assert.match(byNumber.get(1036).title, /^DOC 페이지 설정 참조 문구/);
  assert.match(byNumber.get(1041).title, /^DOC 페이지 설정 급지 방법/);
  assert.match(byNumber.get(1045).title, /^DOC 페이지 설정 잔여 구현/);
  assert.match(byNumber.get(1056).title, /^DOC 페이지 설정 잔여 보강/);
  assert.match(byNumber.get(1058).title, /^DOC 페이지 설정 잔여 검증/);
  assert.match(byNumber.get(1061).title, /^DOC 페이지 설정 잔여 정리/);
  assert.match(byNumber.get(1064).title, /^DOC 페이지 설정 잔여 종결/);
  assert.match(byNumber.get(1074).title, /^modal-doc-9 잔여 번들/);
  assert.match(byNumber.get(1091).title, /^DOC 페이지 설정 완전 번들/);
  assert.match(byNumber.get(1096).title, /^컨트롤 갤러리 스크린샷 회귀 기준선 OS 분리/);
  assert.match(byNumber.get(1097).title, /^Pages\(\.pages\) 편집 화면 UI·UX·SVG 참조 워드프로세서 기준/);
  assert.match(byNumber.get(1098).title, /^올가미\(`pen-lasso`\) 리본 아이콘 참조 앱 24×24 단일 경로 통일/);
  assert.match(byNumber.get(1099).title, /^pptx5-query 0\.9\.3 아주 작은 차트 크기 패닉 로컬 패치/);
  assert.match(byNumber.get(1100).title, /^SHEET 셀 밀기 — 떠 있는 그림·차트·도형 앵커를 셀과 함께 이동/);
  assert.match(byNumber.get(1101).title, /^DOC 페이지 테두리 그림 테두리·머리글\/바닥글 둘러싸기·3차원 ODT 왕복/);
  assert.match(byNumber.get(1102).title, /^DOC 페이지 테두리 참조 실캡처 1:1 대조 재작업/);
  assert.match(byNumber.get(1103).title, /^DOC 붙여넣기 옵션 `그림` 선택 구간 변환/);
  assert.match(byNumber.get(1104).title, /^SLIDE 전환 52종·전환 소리 프리셋\/반복\/이전 소리 중지·애니메이션 5종 확장/);
  assert.match(byNumber.get(1140).title, /^PDF·Pages 새 창 동일 문서 실시간 버퍼 공유 1:1 구현/);
  assert.match(byNumber.get(1141).title, /^PDF 창 내부 분할 보기\(분할·스프레드시트 분할\) 1:1 구현/);
  assert.match(byNumber.get(1142).title, /^SHEET 창 분할\(나누기\) 2분할·4분할·분할선·독립 탐색·문서별 영속화/);
  assert.match(byNumber.get(1143).title, /^DOC 옵션 리본 사용자 지정 탭 한국어 실캡처 1:1 정렬 및 전체 기능 실배선/);
  assert.match(byNumber.get(1144).title, /^DOC 옵션 언어 탭 한국어 실캡처 1:1 정렬 및 표시·작성 언어 목록 실배선/);
  assert.match(byNumber.get(1145).title, /^DOC 옵션 빠른 실행 도구 모음 탭 한국어 실캡처 1:1 정렬 및 필터·구분 기호·수정·위치·레이블 실배선/);
  assert.match(byNumber.get(1146).title, /^DOC 옵션 일반 탭 한국어 실캡처 1:1 정렬 및 다중 디스플레이·드래그·자동 리본·개인 설정 실배선/);
  assert.match(byNumber.get(1147).title, /^SHEET·SLIDE 옵션 접근성 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1148).title, /^SHEET·SLIDE 옵션 리본 사용자 지정 탭 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1149).title, /^SHEET·SLIDE 옵션 빠른 실행 도구 모음 탭 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1150).title, /^DOC 옵션 언어 교정 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1151).title, /^DOC 옵션 저장 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1152).title, /^HWP 창 목록 대화상자·일괄 저장·선택 창 배열 1:1 구현/);
  assert.match(byNumber.get(1153).title, /^SLIDE 빠른 실행 도구 모음 리본 아래 배치 기준 고정/);
  assert.match(byNumber.get(1154).title, /^SHEET 옵션 수식 탭 한국어 실캡처 1:1 재구성/);
  assert.match(byNumber.get(1155).title, /^SLIDE 옵션 언어 교정 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1156).title, /^수동 업데이트 확인 메뉴·제품 정보 트리거 및 상태 피드백 구현/);
  assert.match(byNumber.get(1160).title, /^DOC 목차 옵션·수정 하위 대화상자와 색인·그림 목차·관련 근거 목차 탭 구현/);
  assert.match(byNumber.get(1161).title, /^버튼 너비 토큰 규격\(짧은\/기본\/긴\/최장\) 및 전 대화상자 버튼 너비 수렴/);
  assert.match(byNumber.get(1162).title, /^HWP 스튜디오 버튼·박스 너비·인셋·라벨 간격·단위 스테퍼 토큰 수렴/);
  assert.match(byNumber.get(1163).title, /^확대·축소 -\/\+ 버튼과 SVG 아이콘 분리 배치 전수 수정/);
  assert.match(byNumber.get(1164).title, /^홈 허브 창을 문서 창과 분리해 유지/);
  assert.match(byNumber.get(1165).title, /^CI 기준선 Node 7건·DOC 옵션 저장 탭 Linux 글꼴 레이아웃 4건 수정/);
  assert.match(byNumber.get(1166).title, /^SHEET 옵션 언어 교정 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1167).title, /^SHEET·SLIDE 옵션 저장·언어 교정 콤보·단추 너비 토큰 정렬/);
  assert.match(byNumber.get(1168).title, /^사용자 인터페이스 옵션 3\/5 정리, SHEET 빠른 분석·미니 도구 모음 배선과 전 기능 점검표/);
  assert.match(byNumber.get(1169).title, /^DOC·SHEET·SLIDE 옵션 고급 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1170).title, /^SHEET·SLIDE 표시 옵션 감사와 시트 보기 상태·스마트 가이드 영속화/);
  assert.match(byNumber.get(1171).title, /^DOC·SHEET·SLIDE 옵션 추가 기능 탭 신설 및 브랜드 문구·토큰 정렬/);
  assert.match(byNumber.get(1172).title, /^DOC·SHEET·SLIDE 접근성 옵션 탭 완성 번들/);
  assert.match(byNumber.get(1173).title, /^SHEET 옵션 데이터 탭 추가와 수식·데이터 탭 완성 번들/);
  assert.match(byNumber.get(1174).title, /^SHEET 빠른 분석·미니 도구 모음 항목별 아이콘 분리와 차트 종류별 SVG 재작업/);
  assert.match(byNumber.get(1175).title, /^피벗 대체 텍스트 스키마·영속화 분리 완성/);
  assert.match(byNumber.get(1176).title, /^피벗 테이블 옵션 대체 텍스트 탭 UI 신설/);
  assert.match(byNumber.get(1177).title, /^피벗 대체 텍스트 실제 엔진 XLSX 왕복 시험 고정/);
  assert.match(byNumber.get(1178).title, /^피벗 테이블 옵션 나머지 5탭과 기본 레이아웃 편집 완성/);
  assert.match(byNumber.get(1179).title, /^피벗 옵션 저장 전용 12종 렌더링 배선과 기본 레이아웃 적용·네이티브 XLSX 상호 운용/);
  assert.match(byNumber.get(1180).title, /^피벗 옵션 잔여 경계 완성/);
  assert.match(byNumber.get(1181).title, /^피벗 사용자 지정 목록 통합 문서 저장·부분 정렬·빈 항목 한글 표시/);
  assert.match(byNumber.get(1182).title, /^피벗 사용자 지정 목록 암호화 XLSX 보존·저장 분리·내장 목록 일치 기준/);
  assert.match(byNumber.get(1183).title, /^피벗 사용자 지정 목록 암호화 교차 호환·전역 목록 지연 저장·ZIP 부분 재압축/);
  assert.match(byNumber.get(1184).title, /^피벗 조사식·대용량 암호화 경로·전역 목록 초안 수명·ZIP CRC 검증/);
  assert.match(byNumber.get(1185).title, /^피벗 암호화 경계 가드·상한 문구·ZIP 재압축 신뢰 경계/);
  assert.match(byNumber.get(1186).title, /^박스 full 너비 남용 전수 축소·허용 목록 런타임 가드와 콤보 토큰 수렴/);
  assert.match(byNumber.get(1187).title, /^긴 텍스트 full 복원, 콤보 실측 예외 재검증과 행 지배 60% 가드/);
  assert.match(byNumber.get(1188).title, /^DOC 목차 숨김 3탭 콤보 너비 수렴·미리보기 열 clip 해소와 전 모달 숨김 탭 감사/);
  assert.match(byNumber.get(1189).title, /^숨김 탭 6종 비콤보 위반 23건 전수 수정과 공통 레이아웃 단계 편입·탭 전환 가드/);
  assert.match(byNumber.get(1190).title, /^조건부 표시 상태 전수 편입·토큰 수렴과 상태 전환 가드/);
  assert.match(byNumber.get(1191).title, /^조건부 표시 상태 잔여 편입·하위 상태 전수 측정과 HWP 감사 보강/);
  assert.match(byNumber.get(1192).title, /^조건부 하위 상태 전수 감사와 HWP 대화상자 편입·토큰 수렴/);
  assert.match(byNumber.get(1193).title, /^HWP 페이지 개체 선택 레이아웃과 수식 삭제·경계 계약/);
  assert.match(byNumber.get(1194).title, /^HWP 차트 데이터 편집·내보내기 왕복과 레이아웃 근사 경계 개선/);
  assert.match(byNumber.get(1195).title, /^HWP 차트 잔여 경계: 중첩 차트·종류 변경·보호\/배포용 내보내기·편집 용지 규격/);
  assert.match(byNumber.get(1196).title, /^HWP 중첩 차트 클릭 선택·컨테이너 주소 정합과 편집 용지 제본용 여백 행 실측 확정/);
  assert.match(byNumber.get(1197).title, /^HWP 각주·미주 문단 조판·렌더링과 빈 차트·동일 차트 결정적 선택 상자/);
  assert.match(byNumber.get(1198).title, /^HWP 각주·미주 출력 경로 조판·넘침 쪽·머리말\/꼬리말 각주와 noteRef 개체 편집/);
  assert.match(byNumber.get(1199).title, /^HWP 각주 경계 재흐름·머리말 각주 의미·개체 확장 속성과 오프셋 이동/);
  assert.match(byNumber.get(1200).title, /^HWP 각주 개체 저장 필드 렌더·글상자 주소 구분과 보호·배포용 메타 암호화/);
  assert.match(byNumber.get(1201).title, /^HWP 남은 대화상자 네이티브 경로 구현과 감사 편입/);
  assert.match(byNumber.get(1202).title, /^HWP 개체 속성 확장 필드·선택 상태 정리와 중첩 수식·하이퍼링크 주소/);
  assert.match(byNumber.get(1203).title, /^HWP 확장 개체 속성 렌더링, 안정 개체 주소와 중첩 셀·각주 수식·셀 메모/);
  assert.match(byNumber.get(1204).title, /^HWP 개체 속성 잔여 경계 — 캡션·방사형 그러데이션·글상자 여백·중첩 셀 주소·각주 메모/);
  assert.match(byNumber.get(1205).title, /^설명·힌트 문구 전수 제거 통합과 재발 방지 가드/);
  assert.match(byNumber.get(1206).title, /^HWP 여백\/캡션 '모두' 스테퍼·개체 속성 대화상자 라벨 열과 박스 시작 정렬/);
  assert.match(byNumber.get(1207).title, /^HWP 개체 속성 대화상자 라벨 열과 박스 시작선 통일/);
  assert.match(byNumber.get(1208).title, /^HWP 셀·머리말\/꼬리말 그림·도형 속성 RPC와 중첩 선택 프레임/);
  assert.match(byNumber.get(1209).title, /^HWP 셀 나누기 대화상자 줄\/칸 라벨 열 정렬/);
  assert.match(byNumber.get(1217).title, /^Step 3 공통 `PageLayerTree` Paint IR/);
  assert.match(byNumber.get(1218).title, /^Step 4 PDF 순수 Rust 렌더러/);
  assert.match(byNumber.get(1219).title, /^Steps 5~7 오픈소스 포맷 백엔드/);
  assert.match(byNumber.get(1220).title, /^Step 8 라이선스 정책\(`deny\.toml`\)/);
  assert.match(byNumber.get(1221).title, /^Phase B 구 엔진 4종/);
  assert.match(byNumber.get(1222).title, /^Wave C 비시각 백엔드 일괄 완료/);
  assert.match(byNumber.get(1223).title, /^Phase B 최종 클린 릴리스 바이너리 크기 실측/);
  assert.match(byNumber.get(1224).title, /^`pgx2` 2\.1\.0 워크스페이스 업그레이드/);
  assert.match(byNumber.get(1225).title, /^3OS 결정적 번들 폰트 렌더링/);
  assert.match(byNumber.get(1226).title, /^QA 승인 시각 UI 일괄 반영/);
  assert.match(byNumber.get(1105).title, /^DOC 페이지 테두리 잔여 완전 번들/);
  assert.match(byNumber.get(1106).title, /^SHEET 보기 ▸ 창 범위 밖 확정/);
  assert.match(byNumber.get(1107).title, /^SLIDE 도형 서식 열 창과 열 사이 기본 간격/);
  assert.match(byNumber.get(1108).title, /^SLIDE 오디오 녹음 완전 번들/);
  assert.match(byNumber.get(1109).title, /^슬라이드 ODP 잔여 완전 번들/);
  assert.match(byNumber.get(1111).title, /^SLIDE ODP 구역·숨긴 개체·전환 소리 이름 잔여 완전 번들/);
  assert.match(byNumber.get(1113).title, /^HWP 메모 창·메모 모양·메모 보이기\/숨기기 완전 번들/);
  assert.match(byNumber.get(1114).title, /^HWP 맥락 도구 상자·개인 정보\/문서 보안·스킨 설정·정렬\/개요 형식 완전 번들/);
  assert.match(byNumber.get(1115).title, /^한글 다단 설정 나누기 빈 문단 삽입/);
  assert.match(byNumber.get(1116).title, /^HWP 편집기 빠진 항목 완전 번들/);
  assert.match(byNumber.get(1117).title, /^HWP 문서 정보 요약 편집/);
  assert.match(byNumber.get(1118).title, /^DOC 편지 병합 잔여 완전 번들/);
  assert.match(byNumber.get(1119).title, /^DOC 새 창·동기 스크롤·편집 제한 예외·옵션 10탭·표시 옵션 잔여 완전 번들/);
  assert.match(byNumber.get(1120).title, /^DOC 인용·참고 문헌·WordArt·ODT\/HWPX 저장 손실 잔여 완전 번들/);
  assert.match(byNumber.get(1121).title, /^DOC 읽기 모드 탐색 창·메모 표시·도구\(찾기\) 연결 및 표시 상태 영속화/);
  assert.match(byNumber.get(1122).title, /^DOC 단 대화상자 3단 이상 개별 너비·간격·`이 지점부터` 저장\/재열기 왕복 완성/);
  assert.match(byNumber.get(1123).title, /^대규모 문서·시트·HWP 코파일럿 UX 전면 개편 및 하이브리드 렌더링·세션 다중화/);
  assert.match(byNumber.get(1124).title, /^코파일럿 HWP 리치 서식·표 편집 완전 연결 및 엔터프라이즈 Azure OpenAI·시스템 프록시·opt-in LAN 연동/);
  assert.match(byNumber.get(1125).title, /^코파일럿 2단계 적응형 실시간 안무/);
  assert.match(byNumber.get(1126).title, /^코파일럿 에이전트 하네스 전면 강화/);
  assert.match(byNumber.get(1127).title, /^HWP 문서 정보 전 5탭 박스 너비 토큰 규격화/);
  assert.match(byNumber.get(1128).title, /^DOC 창 나누기 동일 문서 상하 분할 1:1 구현/);
  assert.match(byNumber.get(1129).title, /^코파일럿 2차 Live-UX/);
  assert.match(byNumber.get(1130).title, /^DOC 새 창 동일 문서 실시간 버퍼 공유 1:1 구현/);
  assert.match(byNumber.get(1131).title, /^DOC 페이지 테두리 장식하기 164종 완전 번들/);
  assert.match(byNumber.get(1132).title, /^사용 중 전체 SVG 전수 시각·구조 감사/);
  assert.match(byNumber.get(1133).title, /^코파일럿 에이전트 하네스 2차 심층 고도화/);
  assert.match(byNumber.get(1134).title, /^SLIDE 애니메이션 체커보드·쐐기 아이콘 참조 실캡처 1:1 대조 재작성/);
  assert.match(byNumber.get(1135).title, /^SHEET·SLIDE 새 창 동일 문서 실시간 버퍼 공유 1:1 구현/);
  assert.match(byNumber.get(1136).title, /^DOC 옵션 접근성 탭 한국어 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1138).title, /^HWP 보기 드롭다운·창 그룹 펼침 실캡처 1:1 정렬/);
  assert.match(byNumber.get(1139).title, /^BASE·BOARD 새 창 동일 문서 실시간 버퍼 공유/);
  assert.match(byNumber.get(591).title, /^테두리 및 음영 대화상자/);
  assert.match(byNumber.get(618).title, /^문서 붙여넣기 그림/);
  assert.match(byNumber.get(619).title, /^rhwp 0\.9\.3 WASM/);
  assert.match(byNumber.get(682).title, /^rhwp를 0\.9\.3으로/);
  assert.match(byNumber.get(844).title, /^패리티 잔여 4차/);
  assert.match(byNumber.get(845).title, /^정책 결정 문서 PD 번호/);
  assert.ok(legacyIds.has(53));
});

test("a clean minimal policy fixture passes including legacy references and 4-digit PD numbers", () => {
  const policy = `# Policy Decisions

## 초기 기록 (PD-067 이전, Swift 시기)

### 21. PD-030 ~ PD-034: 초기 범위

- **Decision**: PD-030과 PD-032를 따릅니다.

## PD-067. 예시 하나

- **Decision (\`PD-067\`)** PD-030과 PD-067을 참조합니다.

## PD-068. 예시 둘

- **Decision (\`PD-068\`)** 둘째 결정입니다.
`;
  assert.deepEqual(fixtureProblems(policy), []);

  const fourDigit = `# Policy Decisions

## PD-1000: 네 자리 정책 결정

- **Decision (\`PD-1000\`)** 네 자리 번호 PD-1000을 지원합니다.
`;
  assert.deepEqual(
    fixtureProblems(fourDigit, { "README.md": "See docs/policy-decisions.md and PD-1000.\n" }),
    []
  );
  const missingFourDigit = fixtureProblems(fourDigit, {
    "README.md": "See docs/policy-decisions.md and PD-1001.\n",
  });
  assert.ok(missingFourDigit.some((problem) => problem.includes("references missing PD-1001")));
});

test("duplicate numbers and duplicate titles are rejected", () => {
  const duplicateNumber = `${validPolicy}\n## PD-068. 다른 제목\n\n- **Decision (\`PD-068\`)** 중복입니다.\n`;
  const numberProblems = fixtureProblems(duplicateNumber);
  assert.ok(numberProblems.some((problem) => problem.includes("PD-068 has duplicate headings")));

  const duplicateTitle = `${validPolicy}\n## PD-069. 예시 하나\n\n- **Decision (\`PD-069\`)** 같은 제목입니다.\n`;
  const titleProblems = fixtureProblems(duplicateTitle);
  assert.ok(titleProblems.some((problem) => problem.includes('Duplicate PD title "예시 하나"')));
});

test("mismatched Decision labels, missing Decision fields, and malformed headings are rejected", () => {
  const policy = `# Policy Decisions

## 기록 형식 (Entry Format)

## 초기 기록 (PD-067 이전, Swift 시기)

### 1. 초기 예시

- **Decision**: 초기 항목입니다.

## PD-067. 예시 하나

- **Decision (\`PD-068\`)** 라벨이 다릅니다.

## PD-068. 예시 둘

- **Status** Implemented

## PD-069-099. 잘못된 제목

- **Decision (\`PD-069\`)** 형식 오류입니다.
`;
  const problems = fixtureProblems(policy);
  assert.ok(problems.some((problem) => problem.includes("PD-067 Decision label names PD-068")));
  assert.ok(problems.some((problem) => problem.includes("PD-068 has no Decision field")));
  assert.ok(problems.some((problem) => problem.includes("malformed PD heading")));
});

test("missing in-document and external references are rejected while fixture IDs stay scoped", () => {
  const policy = validPolicy.replace(
    "- **Decision (`PD-068`)** 둘째 결정입니다.",
    "- **Decision (`PD-068`)** PD-099와 PD-030을 참조합니다."
  );
  const problems = fixtureProblems(policy, {
    "README.md": "See docs/policy-decisions.md and PD-067.\n",
    "scripts/example.mjs": "// PD-088 reference\n",
    "scripts/test-rhwp-bump-check.mjs": '// fixture PD-901 and PD-902\n',
  });
  assert.ok(problems.some((problem) => problem.includes("references missing PD-099")));
  assert.ok(problems.some((problem) => problem.includes("scripts/example.mjs:1 references missing PD-088")));
  assert.ok(!problems.some((problem) => problem.includes("PD-901") || problem.includes("PD-902")));
});

test("unexpected number gaps and a highest number outside the last section are rejected", () => {
  const gapPolicy = validPolicy.replace(
    "## PD-068. 예시 둘\n\n- **Decision (`PD-068`)** 둘째 결정입니다.\n",
    "## PD-070. 예시 둘\n\n- **Decision (`PD-070`)** 둘째 결정입니다.\n"
  );
  const gapProblems = fixtureProblems(gapPolicy);
  assert.ok(gapProblems.some((problem) => problem.includes("Unexpected missing PD number PD-069")));

  const outOfOrder = `# Policy Decisions

## 초기 기록 (PD-067 이전, Swift 시기)

### 1. 초기 예시

- **Decision**: 초기 항목입니다.

## PD-068. 예시 둘

- **Decision (\`PD-068\`)** 둘째 결정입니다.

## PD-067. 예시 하나

- **Decision (\`PD-067\`)** 첫 결정입니다.
`;
  const orderProblems = fixtureProblems(outOfOrder);
  assert.ok(orderProblems.some((problem) => problem.includes("is not the last PD section")));
});

test("empty, BOM, CRLF, invalid UTF-8, and non-newline-terminated files are rejected", () => {
  assert.ok(fixtureProblems("").some((problem) => problem.includes("is empty")));
  assert.ok(fixtureProblems(`\uFEFF${validPolicy}`).some((problem) => problem.includes("UTF-8 BOM")));
  assert.ok(fixtureProblems(validPolicy.replaceAll("\n", "\r\n")).some((problem) => problem.includes("CR line endings")));
  assert.ok(fixtureProblems(`${validPolicy}\u0000`).some((problem) => problem.includes("NUL bytes")));
  assert.ok(fixtureProblems(validPolicy.trimEnd()).some((problem) => problem.includes("does not end with a newline")));
  withFixture({ [POLICY_REL]: Buffer.from([0xff, 0xfe, 0xfd]) , "README.md": "docs/policy-decisions.md\n" }, (dir) => {
    const problems = checkPolicyDecisions(dir, { trackedFiles: [POLICY_REL, "README.md"] });
    assert.ok(problems.some((problem) => problem.includes("not valid UTF-8")));
  });
});

test("an unreferenced policy file is reported as an orphan", () => {
  const problems = fixtureProblems(validPolicy, { "README.md": "No policy link here.\n" });
  assert.ok(problems.some((problem) => problem.includes("is not referenced by any other tracked file")));
});

test("the contract is registered in the guard list, shard weights, and repository hygiene", () => {
  const selector = fs.readFileSync(path.join(REPO, "scripts/ci-select-scope.mjs"), "utf8");
  assert.match(selector, /"test-policy-decisions-contract\.mjs"/);
  const weights = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.ok(Number.isInteger(weights["test-policy-decisions-contract.mjs"]) && weights["test-policy-decisions-contract.mjs"] >= 1);
  const hygiene = fs.readFileSync(path.join(REPO, "scripts/check-repo-hygiene.mjs"), "utf8");
  assert.match(hygiene, /"scripts\/policy-decisions-contract\.mjs"/);
  assert.match(hygiene, /"scripts\/test-policy-decisions-contract\.mjs"/);
  assert.match(hygiene, /checkPolicyDecisions\(ROOT\)/);
});
