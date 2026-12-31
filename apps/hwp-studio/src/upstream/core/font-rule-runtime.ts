/**
 * Bundled local font-rule runtime for ConsorsOffice HWP Studio.
 *
 * Replaces upstream generated CDN font-rule projections with a self-contained
 * local catalog backed strictly by assets/fonts/fonts.json (OFL-1.1).
 */

export type ProjectedFontFormat = 'woff2' | 'woff' | 'truetype' | 'opentype';

export type ProjectedSubstitutionEntry = readonly [
  sourceFace: string,
  sourceAltType: number,
  targetFace: string,
  targetAltType: number,
  ruleId: string,
];

export interface ProjectedWebFontEntry {
  name: string;
  file: string;
  format: ProjectedFontFormat;
  unicodeRange?: string;
  ruleId: string;
}

export interface ProjectedCanvasKitSource {
  url: string;
  aliases: string[];
}

export interface ProjectedCanvasKitPlanOptions {
  disableExternalWebFonts?: boolean;
  localFontBaseUrl?: string;
  availableLocalFiles?: ReadonlySet<string>;
}

export interface ProjectedCanvasKitPlan {
  sources: ProjectedCanvasKitSource[];
  unavailableFonts: string[];
  ruleIds: string[];
}

export interface CanvasKitRule {
  ruleId: string;
  sourceBoundaryId: string;
  sourceFace: string | null;
  targetFaceOrPolicy: string;
}

export interface ProjectedSubstituteTarget {
  face: string;
  altType: number;
  ruleId: string;
}

export interface ProjectedGovernmentSuccessor {
  sourceFace: string;
  targetFace: string;
  order: number;
  ruleId: string;
}

const DEFAULT_SUBSTITUTIONS: readonly ProjectedSubstitutionEntry[] = Object.freeze([
  Object.freeze(['굴림', 2, 'Noto Sans KR', 2, 'local.subst.gulim']),
  Object.freeze(['굴림체', 2, 'Noto Sans KR', 2, 'local.subst.gulimche']),
  Object.freeze(['돋움', 2, 'Noto Sans KR', 2, 'local.subst.dotum']),
  Object.freeze(['돋움체', 2, 'Noto Sans KR', 2, 'local.subst.dotumche']),
  Object.freeze(['맑은 고딕', 2, 'Noto Sans KR', 2, 'local.subst.malgun']),
  Object.freeze(['함초롬돋움', 2, 'Noto Sans KR', 2, 'local.subst.hamchorom-dotum']),
  Object.freeze(['바탕', 2, 'Noto Serif KR', 2, 'local.subst.batang']),
  Object.freeze(['바탕체', 2, 'Noto Serif KR', 2, 'local.subst.batangche']),
  Object.freeze(['궁서', 2, 'Noto Serif KR', 2, 'local.subst.gungsuh']),
  Object.freeze(['궁서체', 2, 'Noto Serif KR', 2, 'local.subst.gungsuhche']),
  Object.freeze(['함초롬바탕', 2, 'Noto Serif KR', 2, 'local.subst.hamchorom-batang']),
  Object.freeze(['신명조', 2, 'Nanum Myeongjo', 2, 'local.subst.sinmyeongjo']),
  Object.freeze(['휴먼명조', 2, 'Nanum Myeongjo', 2, 'local.subst.human-myeongjo']),
  Object.freeze(['휴먼고딕', 2, 'Nanum Gothic', 2, 'local.subst.human-gothic']),
  Object.freeze(['한양신명조', 2, 'Nanum Myeongjo', 2, 'local.subst.hy-sinmyeongjo']),
  Object.freeze(['한양중고딕', 2, 'Nanum Gothic', 2, 'local.subst.hy-junggothic']),
  Object.freeze(['HY신명조', 2, 'Nanum Myeongjo', 2, 'local.subst.hy-sm']),
  Object.freeze(['HY중고딕', 2, 'Nanum Gothic', 2, 'local.subst.hy-jg']),
  Object.freeze(['HY견고딕', 2, 'Nanum Gothic', 2, 'local.subst.hy-gg']),
  Object.freeze(['HY헤드라인M', 2, 'Noto Sans KR', 2, 'local.subst.hy-headline-m']),
  Object.freeze(['나눔고딕', 2, 'Nanum Gothic', 2, 'local.subst.nanum-gothic']),
  Object.freeze(['나눔명조', 2, 'Nanum Myeongjo', 2, 'local.subst.nanum-myeongjo']),
  Object.freeze(['나눔고딕코딩', 2, 'Nanum Gothic Coding', 2, 'local.subst.nanum-coding']),
  Object.freeze(['고운바탕', 2, 'Gowun Batang', 2, 'local.subst.gowun-batang']),
  Object.freeze(['고운돋움', 2, 'Gowun Dodum', 2, 'local.subst.gowun-dodum']),
  Object.freeze(['본고딕', 2, 'Noto Sans KR', 2, 'local.subst.noto-sans']),
  Object.freeze(['본명조', 2, 'Noto Serif KR', 2, 'local.subst.noto-serif']),
]);

export const FONT_RULE_SUBSTITUTION_TABLES: readonly (readonly ProjectedSubstitutionEntry[])[] =
  Object.freeze(Array.from({ length: 7 }, () => DEFAULT_SUBSTITUTIONS));

function substitutionKey(face: string, altType: number): string {
  return `${face}\u0000${altType}`;
}

const substitutionIndex = new Map<string, ProjectedSubstituteTarget>();
for (const [sourceFace, sourceAltType, targetFace, targetAltType, ruleId] of DEFAULT_SUBSTITUTIONS) {
  const key = substitutionKey(sourceFace, sourceAltType);
  if (!substitutionIndex.has(key)) {
    substitutionIndex.set(key, { face: targetFace, altType: targetAltType, ruleId });
  }
}

export function projectedSubstituteTargets(
  fontName: string,
  altType = 0,
  _langId = 0,
): ProjectedSubstituteTarget[] {
  if (!fontName) return [];
  let name = fontName;
  let type = altType || 0;
  if (type === 0) {
    if (substitutionIndex.has(substitutionKey(name, 1))) type = 1;
    else if (substitutionIndex.has(substitutionKey(name, 2))) type = 2;
    else return [];
  }

  const targets: ProjectedSubstituteTarget[] = [];
  const visited = new Set<string>();
  for (let step = 0; step < 15; step += 1) {
    const key = substitutionKey(name, type);
    if (visited.has(key)) break;
    visited.add(key);
    const target = substitutionIndex.get(key);
    if (!target) break;
    targets.push(target);
    name = target.face;
    type = target.altType;
  }
  return targets;
}

export const FONT_RULE_GOVERNMENT_SUCCESSORS: readonly ProjectedGovernmentSuccessor[] = Object.freeze([]);

export const FONT_RULE_DISPLAY_CHAIN_POLICY_IDS: Readonly<Record<string, string>> = Object.freeze({
  direct: 'local.display-chain.direct',
  substituted: 'local.display-chain.substituted',
  fallback: 'local.display-chain.fallback',
});

export const FONT_RULE_WEBFONT_ENTRIES: readonly ProjectedWebFontEntry[] = Object.freeze([
  Object.freeze({ name: 'Noto Sans KR', file: 'fonts/NotoSansKR-Regular.woff2', format: 'woff2', ruleId: 'local.font.noto-sans-kr' }),
  Object.freeze({ name: 'Noto Serif KR', file: 'fonts/NotoSerifKR-Regular.woff2', format: 'woff2', ruleId: 'local.font.noto-serif-kr' }),
  Object.freeze({ name: 'Nanum Gothic', file: 'fonts/NanumGothic-Regular.woff2', format: 'woff2', ruleId: 'local.font.nanum-gothic' }),
  Object.freeze({ name: '나눔고딕', file: 'fonts/NanumGothic-Regular.woff2', format: 'woff2', ruleId: 'local.font.nanum-gothic-ko' }),
  Object.freeze({ name: 'Nanum Myeongjo', file: 'fonts/NanumMyeongjo-Regular.woff2', format: 'woff2', ruleId: 'local.font.nanum-myeongjo' }),
  Object.freeze({ name: '나눔명조', file: 'fonts/NanumMyeongjo-Regular.woff2', format: 'woff2', ruleId: 'local.font.nanum-myeongjo-ko' }),
  Object.freeze({ name: 'Nanum Gothic Coding', file: 'fonts/NanumGothicCoding-Regular.woff2', format: 'woff2', ruleId: 'local.font.nanum-coding' }),
  Object.freeze({ name: 'Gowun Batang', file: 'fonts/GowunBatang-Regular.woff2', format: 'woff2', ruleId: 'local.font.gowun-batang' }),
  Object.freeze({ name: '고운바탕', file: 'fonts/GowunBatang-Regular.woff2', format: 'woff2', ruleId: 'local.font.gowun-batang-ko' }),
  Object.freeze({ name: 'Gowun Dodum', file: 'fonts/GowunDodum-Regular.woff2', format: 'woff2', ruleId: 'local.font.gowun-dodum' }),
  Object.freeze({ name: '고운돋움', file: 'fonts/GowunDodum-Regular.woff2', format: 'woff2', ruleId: 'local.font.gowun-dodum-ko' }),
  Object.freeze({ name: 'D2Coding', file: 'fonts/D2Coding-Regular.woff2', format: 'woff2', ruleId: 'local.font.d2coding' }),
  Object.freeze({ name: 'Pretendard', file: 'fonts/PretendardVariable.woff2', format: 'woff2', ruleId: 'local.font.pretendard' }),
  Object.freeze({ name: 'Spoqa Han Sans', file: 'fonts/SpoqaHanSans-Regular.woff2', format: 'woff2', ruleId: 'local.font.spoqa-han-sans' }),
]);

export function normalizeProjectedFontFamily(value: string): string {
  return value
    .replace(/\u0000/g, '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('en-US');
}

export function isCanvasKitSfntPlanned(_fontName: string): boolean {
  return false;
}

export function resolveProjectedCanvasKitFontPlan(
  requiredFontFamilies: readonly string[],
  _options: ProjectedCanvasKitPlanOptions = {},
): ProjectedCanvasKitPlan {
  const unavailableFonts = [...new Set(requiredFontFamilies.map(v => v.trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, 'ko'));
  return {
    sources: [],
    unavailableFonts,
    ruleIds: ['local.canvaskit.disabled'],
  };
}

export function getProjectedWebFontRuleIds(fontName: string): string[] {
  const normalized = normalizeProjectedFontFamily(fontName);
  return FONT_RULE_WEBFONT_ENTRIES
    .filter(entry => normalizeProjectedFontFamily(entry.name) === normalized)
    .map(entry => entry.ruleId);
}

export function getProjectedCanvasKitRuleIds(fontName: string): string[] {
  return resolveProjectedCanvasKitFontPlan([fontName]).ruleIds;
}

export function generatedCanvasKitRuleCount(): number {
  return 0;
}

export function generatedCanvas2dPaintRuleCount(): number {
  return DEFAULT_SUBSTITUTIONS.length;
}
