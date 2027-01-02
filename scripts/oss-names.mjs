// Regression guard for open-source project names (QA 2026-11-12): documents, comments, tests and log
// strings describe a source by its role and point to THIRD_PARTY_NOTICES.md. The names themselves are
// stored only as SHA-256 digests of the lowercase word, so this file does not contain what it rejects.

import { createHash } from "node:crypto";

/** Names rejected in every tracked text file outside the exempt paths and source headers. */
export const NAME_HASHES = new Set([
  "ae60c9f2c692f51a08cdf4a2e74fc9c1cfca6573dc02848bcd56a4ce35e7531f",
  "86a3381e40ff3052771afc7ad7e945bed670b88072049353b3bce67adb5cdc6b",
  "2bf7cf76a6c689d745dd4b181ab341c4f93792685f2bb72db5e57856ee48935a",
  "f5d3dd4cbe3bbe127d051bc2b21f3349d2f902e2acde01a48e1862221d7a71aa",
  "4011393f356a69582a25dfd73603b974b88e7df6fec0b75793c6155c365e691c",
  "0e0aa517799753a3604fea6c483a46d67ea8f70c4603d96904522cdc4f34d732",
  "962b721c62e4993ce413b8cdf6a47431b7f2bb672bd8838ff8fa08d006c5def2",
  "e9ea23dc2338535b08b5f64d1aa1741271f0ad71ff531cf68683509f4f8d1175",
  "ac67efeecac10252ee8650d0c88c736f1dfb4c07e8d80077b871f7fba15b95a1",
  "fd62f5a90b38c84574f4f3c69caaa71bd338c0b114749899faf87bdee961c17e",
  "45a5228a1dff9cf91975187ae187f0c3d074500995d043abedf430345e343600",
  "ee9021c84f33366bde80b75efa132836e47afa18b9ce58e8077f4c25d039666c",
  "a5a5f449a249941b91422c26c06608edf82edd8058e718e52531208bcfb5c56b",
  "474318d3a5218b18020cd07c5197cdc1ec472f705ff59e48fc6849f7e75f63e0",
  "f61aa7b2b3ae05e5cc8193e0342812b5b40d07e735c40a0711fa9e63b992b9dd",
  "c92ec3b5a8225e4e7e1b5f157762502fb7220add464fdbd6f08237e93fc87add",
  "b9c24d4ff49fc42477660aa25b4dc871e1b45df6d18fa5813702f3bffa10ad61",
  "920beb523db2e52b4aef852816b160bd737668b3530bcbbf28f582354870b5eb",
  "a0b56d9f409f682827fb9ce93a7c697f74bfc9d1671522ec543de07c1e136605",
  "33b98ff5d4f01e2df65dcecffc9a6920f6b8bdcaee52e33bec1accd98a144f09",
  "c1fa00cda12647ce3261d2310c286ea3efb80aea78bebf85354feb47d4bec933",
  "96fd1c63dfeae65e4e322d470b76a8e75b114c371035337024363d53a2ab1c16",
  "da4b50eb5e28a5efd88cfafc59739fac3dfec8d333f418785a08277e9db629a5",
  "faba1e00af8e6c89837f711eeb6f67c0d1bdb573c63abcdcdb2fbf7ab5ad2295",
  "750fda7b74e35f2168cc9d25246d17d22b7c8aafad0395e68a36742ca143c547",
  "9fbf261b62c1d7c00db73afb81dd97fdf20b3442e36e338cb9359b856a03bdc8",
  "9b8f8a7d29275bf790876d4da3b74185e0da91387e2822f0bac7516b6f78297f",
  "88b1deea6a18cfd0d1df1f0048d0946332fe61d1adc2bacb25e5f6a774b56cc5",
  "3b52d97f0c96e295f7110338918f4bdbe41a6fb683641e042281d25c7fcd0501",
  "1510daa2447dfdc6c652ae73c569861c26dc73fd32bdb4eba3b13929afa45999",
  "1926e546e68e62050e4cb3952d185d6173f9056527fea6b3a8bf7c43e4299ef4",
  "e08541a2264a5823ab1b0911556e21da38d91cbe2fbd8902c8c45580ff38c816",
  "57529f20c3adf829c4cc123099e64ce3477c0900df657d9c01ccadb543a5cca7",
  "1fd6202c9bb335c65040575f892b4b9269651729adf08036bf11bc4694d9421d",
  "e7bbb56d624e2fae2909adc7d6253d5d9747670b604ad21b730d5f53ce01231a",
  "b52115ea553c55b7f70ceb81a97870163e02cb159d7d4717abb82d4e606e2465",
  "7d9f530f9585fff51d35b33e346710bbee575fc93700d719f743f9e887503e6b",
  "6a9508c203e0ac2108a10bdc9f668ca99d67d69b6ba7ebf36469ab7d7da98634",
  "ed61b5316368f831560d302dd522d6982d5219914083cf33d8173afe8b304ceb",
  "9eb0f50c11b7ea7ce4d5fbc01702cf3c63d4089b381a19aa845171f3a091b45b",
  "d3153c032c61d143834bb656fa513f1895f3e2713a7c91a42559bc3932722573",
  "fab008f09c50907c943bccc5f49b221f48e601873b3d31be529b38663da36ffa",
  "f84035fd958129fc73b727d45359ca49a595ae8bfdfee54d7ba1fc108951bcf6",
  "44c8cf4ce06117624c595080c2de52d9c7c0b7e6c4cb289da79d5d143a3fd192",
  "567781541aa1d043041ec08be14e1c519629784e3952d0d079ac87640242ba5e",
  "c0ff1e68dd2c7a9976c0220d4f2cadae1b8e88309e19fed0bb7d870b4f4722f8",
]);

/** Crate names rejected in Markdown only; code, Cargo manifests and vendored sources need them to build. */
export const MARKDOWN_NAME_HASHES = new Set([
  "c84571aacaeb100f48d40177463aff9572b07d2405ce2b23fb8b5424157b143d",
  "26ad9c47dd4c00ae4de281d2e7608d16f67810ee1b8c5bad301ea780af2df7aa",
  "cba664e970cf9df2f113417f94070f32cfdb7b726f0874348a45f468b9e36598",
  "24d7e1e68f06be6457d28679000bd0c44edbed16d00e4443562a706b6bb2bc37",
  "32b5d76f87c0c77aba334fb607c96e7e2456cc2e509aaa68428dea7054b2715b",
  "c5abcf2eb1193e5891e98dbc1b2e9c5ff1d5417aaffa45b488e08d6a71bb2582",
  "d19a77e4769b8e483607b2f8e24291c1e6bd9227d06eab6692acbec7029eb28d",
  "9237cdac28ccfac7c092f4fadc90a9cac0087d400f43dc32797dc056925a3c5e",
  "f105e0369fb82969b02741f0953a8af23aac0e9ceda5044a36e84c116392ef06",
  "49f475324eb38c9f7a59b7fd7466c8e2b1c05ca0f054867351fefb4ec0871fbe",
  "572c5162ac839524f1c41781395a68d0ed3a7d4ab86d18d7d124cbe3fee987c8",
  "1ea77cdbaa2f2cc9bdc8d58fe0dd3c51ce9d8dae8971e203a395c6fa3fe099c0",
  "c72f91cd98ee720799c06d7891c71f9db0cfb4306809aab645520fd95268b32c",
  "f769de2e06e88974079226ca432883571600d7fd208c1573f8195e56a34a0b67",
  "81ae28ffeb82d02c3cc00a58e0020046ee3633a56c21fab765e7dffc20c0ca0b",
  "e3701be76fe99578448c1cd93edb12fb5a9d27c2d58eaa9e89f880c2875a7537",
  "587a4f56e495ff8516e615421508c6e0b99233b4f912f747ed19b2df5ff76590",
  "bd8dc2d96c00a89e8bf78cfdb589d6a771a9e5c415ba771c05b16798f86fd185",
  "7f4ba095654cb6ee5cfa4f5a2fe18a0ba61edffd5e53f9c464e6334d06119aa0",
  "d04215fa6330906a6b1be2e8be0464aeafca97ae253672e991e93a56bef76aa4",
  "2077936fddd31f98439650d12f2b041313ac0c4234d9d07c5ad132a538c80342",
  "b8634f81755433276b074d976b20f1d773a784f446ddbf52a42514338938554c",
  "7e5756ac471926973f76a8f29d594b2632503112c76887fb82ba815c2c99ee63",
  "575d03df813bf3a1c9e27cc77869e2a87768486c6a86ef8c46f3fd24db1eafc6",
  "46d48d67bdfa624f83416bd5a6ed8bc8833fcc939040d6e8e555d7b3ab309f73",
  "c285445dd957560e9374d73e70ae4e71a41bf775590dbf7b08b35ba68793a2ce",
  "529af2725c5f0293b15cc3b4f546eb913b7274715548d74febeb82a615ef4fcc",
  "b8b21232d83177bf10c791d2513f28bf65b8c0b0a4fdc1fbbad77e6db10fec05",
  "d686f21395867f07c8954937f50b717e3ae11ce76e827cd03f60ad7687dba475",
  "ce52ae67649162f4bd6bfdd6cd161ddbcd1714b47a185466ca824e9d59258ba7",
  "2e48a0c10c4f8d09049174e57735441badda5ca6eb861fbead1b0bc6245d95d6",
  "74c09a34d636245bc46dc4e8cfb8e716079e53f46247666576616653053cf7e0",
  "1bca179f86fe2cf14eae9905e62fcdb798bf9ecfeacd2661f5481c78e1b5feab",
  "205634c6dcb323fc879f335b2e64b67d53aa43b28615fbdc8f1b3069c663e63b",
]);

// Paths that carry names by obligation: license notices, vendored or submodule sources, font provenance,
// and the About dialog license table (checked against THIRD_PARTY_NOTICES.md by test-about-notice.mjs).
export const EXEMPT_BASENAMES = ["Cargo.toml", "Cargo.lock"];

export const EXEMPT_PREFIXES = [
  "THIRD_PARTY_NOTICES.md",
  "third_party/",
  "vendor/",
  "assets/fonts/",
  "crates/consorsoffice-app/ui/index.html",
];

// Scoped apt package tokens required by the Tier-2 headless oracle CI workflow (PD-1216).
// Base64-encoded so the tokens stay out of this guard file; allowed ONLY in that workflow.
export const CI_PACKAGE_EXCEPTIONS = [
  {
    file: ".github/workflows/engine-oracle.yml",
    tokensB64: [
      "bGlicmVvZmZpY2Utd3JpdGVy",
      "bGlicmVvZmZpY2UtY2FsYw==",
      "bGlicmVvZmZpY2UtaW1wcmVzcw==",
      "cG9wcGxlci11dGlscw==",
    ],
  },
];

// Standard identifiers (PDF character collection and CMap names, a PDF dictionary value, an OLE2 stream
// name of the binary presentation format) that spell a product or company name inside a format
// specification; Base64 so they stay out of the source text. The last five are the markers a spreadsheet
// program's clipboard HTML carries (an XML namespace, the ProgId value, the workbook element, a style
// property prefix): the clipboard reader has to match them as written, in lower case.
export const STANDARD_IDENTIFIERS_B64 = [
  "QWRvYmUtS29yZWEx",
  "QWRvYmUtSWRlbnRpdHktVUNT",
  "QWRvYmUtSWRlbnRpdHktMA==",
  "L1JlZ2lzdHJ5IChBZG9iZSk=",
  "U3RyKGIiQWRvYmUiKQ==",
  "UG93ZXJQb2ludCBEb2N1bWVudA==",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2Uvd29yZC8yMDEwL3dvcmRtbA==",
  "dXJuOnNjaGVtYXMtbWljcm9zb2Z0LWNvbTpvZmZpY2U6ZXhjZWw=",
  "dXJuOnNjaGVtYXMtbWljcm9zb2Z0LWNvbTpvZmZpY2U6b2ZmaWNl",
  "dXJuOnNjaGVtYXMtbWljcm9zb2Z0LWNvbTpvZmZpY2U6d29yZA==",
  "ZXhjZWwuc2hlZXQ=",
  "ZXhjZWx3b3JrYm9vaw==",
  "bXNvLWV4Y2Vs",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvZHJhd2luZy8yMDEwL21haW4=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvcG93ZXJwb2ludC8yMDEwL21haW4=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvcG93ZXJwb2ludC8yMDEyL21haW4=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvcG93ZXJwb2ludC8yMDE1LzA5L21haW4=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvMjAwNi9lbmNyeXB0aW9u",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvMjAwNi9rZXlFbmNyeXB0b3IvcGFzc3dvcmQ=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvMjAwNi9rZXlFbmNyeXB0b3IvY2VydGlmaWNhdGU=",
  "YXBwbGljYXRpb24vdm5kLm1zLXBvd2VycG9pbnQuYXV0aG9ycyt4bWw=",
  "YXBwbGljYXRpb24vdm5kLm1zLXBvd2VycG9pbnQuY29tbWVudHMreG1s",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvMjAxOC8xMC9yZWxhdGlvbnNoaXBzL2F1dGhvcnM=",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvMjAxOC8xMC9yZWxhdGlvbnNoaXBzL2NvbW1lbnRz",
  "aHR0cDovL3NjaGVtYXMubWljcm9zb2Z0LmNvbS9vZmZpY2UvcG93ZXJwb2ludC8yMDE4LzgvbWFpbg==",
  "aHR0cDovL29wZW5vZmZpY2Uub3JnLzIwMTAvZHJhdw==",
];

// A file that adapts a published implementation names it in its leading comment block (license and
// copyright duty). Only that block is exempt, and only when it states the adaptation.
const ATTRIBUTION_MARKER = /참조 구현|구조 참조|reference implementation|adapted from/i;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#)/;
const STANDARD_IDENTIFIERS = STANDARD_IDENTIFIERS_B64.map((b64) => Buffer.from(b64, "base64").toString("utf8"));

// A Rust symbol path (`crate::module::item`) in a profile table is a code identifier, not prose.
const SYMBOL_PATH_PREFIX = /\b[A-Za-z0-9_]+(?=::)/g;
const WORD_RUN_RE = /[A-Za-z0-9_.-]+/g;

// Memoize lowercased token classification so hot repository-wide scans do not re-hash common words.
// Values: null (clean), or { kind: 1 (NAME_HASHES) | 2 (MARKDOWN_NAME_HASHES), prefix: 8-hex }.
const TOKEN_VERDICT_CACHE = new Map();
const MAX_CACHE_ENTRIES = 200_000;

function classifyToken(raw) {
  const lower = raw.toLowerCase();
  if (TOKEN_VERDICT_CACHE.has(lower)) return TOKEN_VERDICT_CACHE.get(lower);
  const hash = createHash("sha256").update(lower).digest("hex");
  let verdict = null;
  if (NAME_HASHES.has(hash)) verdict = { kind: 1, prefix: hash.slice(0, 8) };
  else if (MARKDOWN_NAME_HASHES.has(hash)) verdict = { kind: 2, prefix: hash.slice(0, 8) };
  if (TOKEN_VERDICT_CACHE.size < MAX_CACHE_ENTRIES) TOKEN_VERDICT_CACHE.set(lower, verdict);
  return verdict;
}

/** Content with its attribution header (if any) blanked, so line numbers stay the same. */
export function withoutAttributionHeader(content) {
  const lines = content.split("\n");
  let end = 0;
  while (end < lines.length && COMMENT_LINE.test(lines[end])) end += 1;
  if (!ATTRIBUTION_MARKER.test(lines.slice(0, end).join("\n"))) return content;
  return [...lines.slice(0, end).map(() => ""), ...lines.slice(end)].join("\n");
}

function matchRun(run, markdown) {
  if (!run.includes(".") && !run.includes("-")) {
    const verdict = classifyToken(run);
    if (verdict && (verdict.kind === 1 || markdown)) return verdict.prefix;
    return null;
  }
  const parts = run.split(/([.-])/);
  for (let from = 0; from < parts.length; from += 2) {
    let acc = parts[from];
    let verdict = classifyToken(acc);
    if (verdict && (verdict.kind === 1 || markdown)) return verdict.prefix;
    for (let to = from + 2; to < parts.length; to += 2) {
      acc += parts[to - 1] + parts[to];
      verdict = classifyToken(acc);
      if (verdict && (verdict.kind === 1 || markdown)) return verdict.prefix;
    }
  }
  return null;
}

/** 1-based line numbers and digest prefixes of rejected names in `content` of the tracked file `rel` (one hit per word run). */
export function ossNameHits(rel, content) {
  if (EXEMPT_BASENAMES.includes(rel.split("/").pop())) return [];
  if (EXEMPT_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(prefix))) return [];
  const markdown = rel.endsWith(".md");
  let text = withoutAttributionHeader(content);
  if (markdown && text.includes("::")) text = text.replace(SYMBOL_PATH_PREFIX, "");
  for (const identifier of STANDARD_IDENTIFIERS) {
    if (text.includes(identifier)) text = text.split(identifier).join("");
  }
  for (const entry of CI_PACKAGE_EXCEPTIONS) {
    if (entry.file !== rel) continue;
    for (const b64 of entry.tokensB64) {
      const token = Buffer.from(b64, "base64").toString("utf8");
      if (text.includes(token)) text = text.split(token).join("");
    }
  }
  const hits = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    WORD_RUN_RE.lastIndex = 0;
    let match;
    while ((match = WORD_RUN_RE.exec(line)) !== null) {
      const prefix = matchRun(match[0], markdown);
      if (prefix) hits.push({ line: index + 1, hash: prefix });
    }
  }
  return hits;
}
