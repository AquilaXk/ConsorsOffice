// Locale key contract tests: real repository catalogs plus positive and negative fixtures.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  UPSTREAM_CHECKOUT_SKIP_REASON,
  UPSTREAM_LOCALES_REL,
  auditI18nLocaleContract,
  extractPlaceholders,
  parseBilingualSource,
  parseJsonCatalog,
} from "./i18n-locale-contract.mjs";
import { applyKoOverrides } from "./hwp-studio-ko-overrides.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const VALID_OVERRIDES = `${JSON.stringify({ "ui.label": "라벨 {p1}", "ui.plain": "평문" }, null, 2)}\n`;
const VALID_ASTRO = [
  "export default {",
  "  locales: {",
  '    root: { label: "한국어", lang: "ko" },',
  '    en: { label: "English", lang: "en" },',
  "  },",
  "};",
  "",
].join("\n");
const VALID_NAV = [
  "export type Lang = 'ko' | 'en';",
  "export type Text = Record<Lang, string>;",
  "export const NAV = [",
  "  {",
  "    label: { ko: '시작', en: 'Start' },",
  "    links: [{ slug: 'a', label: { ko: '안내', en: 'Guide' } }],",
  "  },",
  "];",
  "export const langOf = (locale: string | undefined): Lang => (locale === 'en' ? 'en' : 'ko');",
  "",
].join("\n");
const VALID_FORMATS = [
  "import type { Text } from './nav';",
  "export const FORMAT_ROWS = [",
  "  { name: 'DOCX', note: { ko: '보존', en: 'Kept' } },",
  "];",
  "",
].join("\n");
const VALID_CONTENT_CONFIG = [
  'import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";',
  'import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";',
  "export const collections = {",
  "  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),",
  "  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),",
  "};",
  "",
].join("\n");
const VALID_KO_CATALOG = [
  "const catalog = {",
  '  "ui.label": "라벨 {p1}",',
  '  "ui.plain": "평문",',
  "} as const;",
  "",
  "export default catalog;",
  "",
].join("\n");
const VALID_EN_CATALOG = [
  "const catalog = {",
  '  "ui.label": "Label {p1}",',
  '  "ui.plain": "Plain",',
  "} as const;",
  "",
  "export default catalog;",
  "",
].join("\n");

function write(root, rel, content) {
  const full = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eo-i18n-locale-"));
  write(root, "config/rhwp-studio-ko-overrides.json", VALID_OVERRIDES);
  write(root, "docs-site/astro.config.mjs", VALID_ASTRO);
  write(root, "docs-site/src/data/nav.ts", VALID_NAV);
  write(root, "docs-site/src/data/formats.ts", VALID_FORMATS);
  return root;
}

function withFixture(callback) {
  const root = makeFixture();
  try {
    return callback(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function addUpstream(root) {
  write(root, `${UPSTREAM_LOCALES_REL}/ko.ts`, VALID_KO_CATALOG);
  write(root, `${UPSTREAM_LOCALES_REL}/en.ts`, VALID_EN_CATALOG);
  write(root, "apps/hwp-studio/index.html", '<button data-i18n="ui.plain"></button>\n');
  write(
    root,
    "apps/hwp-studio/src/main.ts",
    "import { t } from '@/i18n/index.ts';\nconst a = t('ui.plain');\nconst b = t('ui.label');\n",
  );
}

test("tracked locale sources satisfy the key contract", () => {
  const audit = auditI18nLocaleContract(REPO);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.summary.requiredFiles, 3);
  assert.equal(audit.summary.overrideKeys, 40);
  assert.equal(audit.summary.bilingualObjects, 35);
  assert.deepEqual(audit.summary.locales, ["ko", "en"]);
  assert.deepEqual(audit.summary.configuredLocales, ["ko", "en"]);
});

test("valid fixture passes and counts locale objects", () => {
  withFixture((root) => {
    const audit = auditI18nLocaleContract(root);
    assert.deepEqual(audit.problems, []);
    assert.equal(audit.summary.bilingualObjects, 3);
    assert.equal(audit.summary.overrideKeys, 2);
    assert.equal(audit.summary.upstreamChecked, false);
  });
});

test("JSON catalogs reject duplicates, wrong types, malformed keys and empty values", () => {
  const cases = [
    ['{"a.b":"x","a.b":"y"}', /duplicate key "a\.b"/],
    ['{"a.b":"  "}', /empty value/],
    ['{"a.b":1}', /value must be a string/],
    ['{"a b":"x"}', /malformed key/],
    ['{"a.b":"값 {p1"}', /malformed placeholder/],
    ['{"a.b":"값 }"}', /malformed placeholder/],
    ["{", /invalid JSON/],
    ["", /empty file/],
    ["[]", /root must be a JSON object/],
  ];
  for (const [text, pattern] of cases) {
    const problems = [];
    parseJsonCatalog(text, "fixture.json", problems);
    assert.ok(problems.some((problem) => pattern.test(problem)), `${JSON.stringify(text)} -> ${problems.join(" | ")}`);
  }
  assert.deepEqual(extractPlaceholders("값 {p2} {p1} {p2}"), ["p1", "p2", "p2"]);

  const errors = [];
  withFixture((root) => {
    write(root, "config/rhwp-studio-ko-overrides.json", '{"ui.label":"a","ui.label":"b"}\n');
    errors.push(...auditI18nLocaleContract(root).problems);
  });
  assert.ok(errors.some((error) => /duplicate key "ui\.label"/.test(error)));
});

test("bilingual TS sources reject missing, extra, duplicate, empty and placeholder-mismatched keys", () => {
  const cases = [
    ["{ ko: '시작' }", /missing locale key\(s\) en/],
    ["{ ko: '시작', en: 'Start', fr: 'Debut' }", /extra locale key\(s\) fr/],
    ["{ ko: ' ', en: 'Start' }", /empty ko value/],
    ["{ ko: '{p1} 시작', en: 'Start' }", /placeholder mismatch between en and ko/],
    ["{ ko: '시작', ko: '다시', en: 'Start' }", /duplicate key ko/],
    ["{ ko: '시작', en: Start }", /unparsed locale entry/],
  ];
  for (const [object, pattern] of cases) {
    const problems = [];
    parseBilingualSource(`const x = ${object};\n`, "fixture.ts", ["ko", "en"], problems);
    assert.ok(problems.some((problem) => pattern.test(problem)), `${object} -> ${problems.join(" | ")}`);
  }

  withFixture((root) => {
    write(root, "docs-site/src/data/nav.ts", VALID_NAV.replace("{ ko: '안내', en: 'Guide' }", "{ ko: '안내' }"));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /missing locale key\(s\) en/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/src/data/nav.ts", VALID_NAV.replace("export type Lang = 'ko' | 'en';", "export type Lang = 'ko' | 'en' | 'fr';"));
    const problems = auditI18nLocaleContract(root).problems;
    assert.ok(problems.some((problem) => /missing locale key\(s\) fr/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/astro.config.mjs", VALID_ASTRO.replace('    en: { label: "English", lang: "en" },', '    en: { label: "English", lang: "en" },\n    fr: { label: "Francais", lang: "fr" },'));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /configured locale fr is missing from Lang/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/src/data/formats.ts", VALID_FORMATS.replace("import type { Text } from './nav';\n", ""));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /must import Text from \.\/nav/.test(problem)));
  });
});

test("docs-site i18n JSON files check locale codes, loader wiring and cross-locale key parity", () => {
  withFixture((root) => {
    write(root, "docs-site/src/content.config.ts", VALID_CONTENT_CONFIG);
    write(root, "docs-site/src/content/i18n/en.json", '{\n  "expressiveCode.copyButtonCopied": "Copied!"\n}\n');
    const audit = auditI18nLocaleContract(root);
    assert.deepEqual(audit.problems, []);
    assert.deepEqual(audit.summary.i18nFiles, ["docs-site/src/content/i18n/en.json"]);
  });
  withFixture((root) => {
    write(root, "docs-site/src/content/i18n/en.json", '{\n  "expressiveCode.copyButtonCopied": "Copied!"\n}\n');
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /i18n collection loader\/schema is missing/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/src/content.config.ts", VALID_CONTENT_CONFIG);
    write(root, "docs-site/src/content/i18n/fr.json", '{\n  "expressiveCode.copyButtonCopied": "Copie"\n}\n');
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /orphan locale file for unconfigured locale fr/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/src/content.config.ts", VALID_CONTENT_CONFIG);
    write(root, "docs-site/src/content/i18n/en.json", '{\n  "a.key": "Label {p1}",\n  "only.en": "Only English"\n}\n');
    write(root, "docs-site/src/content/i18n/ko.json", '{\n  "a.key": "라벨",\n  "only.ko": "한국어만"\n}\n');
    const problems = auditI18nLocaleContract(root).problems;
    assert.ok(problems.some((problem) => /missing key "only\.en"/.test(problem)));
    assert.ok(problems.some((problem) => /extra key "only\.ko"/.test(problem)));
    assert.ok(problems.some((problem) => /key "a\.key" placeholder mismatch/.test(problem)));
  });
  withFixture((root) => {
    write(root, "docs-site/src/content/i18n/README.md", "notes\n");
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /unexpected non-locale entry/.test(problem)));
  });
});

test("upstream locale catalogs check key parity, overrides, placeholders and static references", () => {
  withFixture((root) => {
    addUpstream(root);
    const audit = auditI18nLocaleContract(root);
    assert.deepEqual(audit.problems, []);
    assert.equal(audit.summary.upstreamChecked, true);
    assert.equal(audit.summary.upstreamKeys, 2);
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, "config/rhwp-studio-ko-overrides.json", `${JSON.stringify({ "ui.label": "라벨", "ui.missing": "없음" }, null, 2)}\n`);
    const problems = auditI18nLocaleContract(root).problems;
    assert.ok(problems.some((problem) => /key "ui\.label": placeholder mismatch with third_party\/rhwp\/rhwp-studio\/src\/i18n\/locales\/ko\.ts/.test(problem)));
    assert.ok(problems.some((problem) => /key "ui\.missing": missing from third_party\/rhwp\/rhwp-studio\/src\/i18n\/locales\/ko\.ts/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, `${UPSTREAM_LOCALES_REL}/en.ts`, VALID_EN_CATALOG.replace('  "ui.plain": "Plain",\n', ""));
    const problems = auditI18nLocaleContract(root).problems;
    assert.ok(problems.some((problem) => /missing key "ui\.plain" present in .*ko\.ts/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, `${UPSTREAM_LOCALES_REL}/ko.ts`, VALID_KO_CATALOG.replace('"평문"', '"  "'));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /empty value/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, `${UPSTREAM_LOCALES_REL}/ko.ts`, VALID_KO_CATALOG.replace('  "ui.plain": "평문",\n', '  "ui.plain": "평문",\n  "ui.plain": "중복",\n'));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /duplicate key "ui\.plain"/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, `${UPSTREAM_LOCALES_REL}/ko.ts`, VALID_KO_CATALOG.replace('  "ui.plain": "평문",\n', '  "ui.plain" "평문",\n'));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /malformed catalog line/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, "apps/hwp-studio/index.html", '<button data-i18n="ui.absent"></button>\n');
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /data-i18n key "ui\.absent" is missing/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    write(root, "apps/hwp-studio/src/main.ts", "import { t } from '@/i18n/index.ts';\nconst a = t('ui.absent');\n");
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /t\(\) key "ui\.absent" is missing/.test(problem)));
  });
  withFixture((root) => {
    addUpstream(root);
    fs.rmSync(path.join(root, ...UPSTREAM_LOCALES_REL.split("/"), "en.ts"));
    assert.ok(auditI18nLocaleContract(root).problems.some((problem) => /en\.ts: missing upstream locale catalog/.test(problem)));
  });
});

test("applyKoOverrides matches keys literally and preserves placeholders", () => {
  const catalog = 'const c = {\n  "aXb": "wrong",\n  "a.b": "값 {p1}",\n};\n';
  assert.equal(
    applyKoOverrides(catalog, { "a.b": "{p1} 바뀜" }),
    'const c = {\n  "aXb": "wrong",\n  "a.b": "{p1} 바뀜",\n};\n',
  );
  assert.throws(() => applyKoOverrides('const c = {\n  "aXb": "wrong",\n};\n', { "a.b": "바뀜" }), /matched 0 times/);
  assert.throws(() => applyKoOverrides(catalog, { "a.b": "바뀜" }), /changes placeholders/);
  assert.throws(() => applyKoOverrides(catalog, { "a.b": "{p2} 바뀜" }), /changes placeholders/);
  assert.throws(() => applyKoOverrides(catalog, { "a.b": "{p1} {p1} 바뀜" }), /changes placeholders/);
});

const UPSTREAM_KO = path.join(REPO, ...UPSTREAM_LOCALES_REL.split("/"), "ko.ts");
test(
  "pinned upstream catalog passes the key and placeholder contract",
  { skip: !fs.existsSync(UPSTREAM_KO) && UPSTREAM_CHECKOUT_SKIP_REASON },
  () => {
    const audit = auditI18nLocaleContract(REPO);
    assert.deepEqual(audit.problems, []);
    assert.equal(audit.summary.upstreamChecked, true);
    assert.ok(audit.summary.upstreamKeys > 0);
  },
);
