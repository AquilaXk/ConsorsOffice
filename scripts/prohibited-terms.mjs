// Prohibited content shared by the repository hygiene guard (tracked files) and the commit message
// guard (PR commits, title and body). Kept Base64-encoded so this file does not itself contain the
// terms it rejects.

// Prohibited external brand tokens + tool/agent tokens in tracked files (Base64 encoded)
export const PROHIBITED_CONTENT_B64 = [
  "cG9sYXJpcyBvZmZpY2U=",     // external brand (en)
  "cG9sYXJpc29mZmljZQ==",     // external brand compact
  "7Y+0652866as7Iqk",         // external brand (ko)
  "7ZWc7Lu07Jik7ZS87Iqk",     // external brand 2 (ko)
  "aGFuY29tIG9mZmljZQ==",     // external brand 2 (en)
  "QUdFTlRTLm1k",             // local-only doc ref 1
  "Q0xBVURFLm1k",             // local-only doc ref 2
  "R0VNSU5JLm1k",             // local-only doc ref 3
  "QW50aWdyYXZpdHk=",         // tool name 1
  "Q2xhdWRlIENvZGU=",         // tool name 2
  "YXF1aWxhLXJldmlldw==",     // internal review skill name
  "c3ViYWdlbnQ=",             // internal orchestration term
  "Q28tQXV0aG9yZWQtQnk6",     // attribution header
  "Q2xhdWRlLVNlc3Npb246",     // session attribution trailer
  "XGJob3BcYg==",           // reference app name (word)
  "Z29sYmlu",             // reference app owner
  "XGJjb20uaGFuY29t", // external company reverse-domain identifier 1 (com.<company>)
  "XGJjb20uaGFhbnNvZnQ=", // external company reverse-domain identifier 2
  "aGFuY29t", // external company short name (en); only the registered MIME token may carry it, see MIME_EXCEPTIONS
  "7ZWc7Lu0", // external company short name (ko), also with a particle attached; no exception
  "7JeR7IWA", // external spreadsheet app (ko)
  "7YyM7JuM7Y+s7J247Yq4", // external presentation app (ko)
  "7Ja064+E67mE", // external software vendor (ko)
  "QXBwbGUgUGFnZXM=", // external page layout app vendor + name
  "c3VwcG9ydC5hcHBsZS5jb20=", // external vendor support URL
  "T25lRHJpdmU=", // external cloud sync service
  "U29uYXJDbG91ZA==", // external static analysis service
  "ZWFzeW9mZmljZQ==", // former internal product name, removed without migration (PD-773)
  "7ZWc6riA6rO87Lu07ZOo7YSw", // external company name (ko); only the required spec notice may carry it, see NOTICE_EXCEPTIONS (keep last)
];

export const PROHIBITED_PATTERNS = PROHIBITED_CONTENT_B64.map(
  // nosemgrep: detect-non-literal-regexp 패턴은 이 파일에 고정된 base64 상수에서만 나오고 외부 입력이 들어오지 않는다
  (b64) => new RegExp(Buffer.from(b64, "base64").toString("utf8"), "i")
);

const decode = (b64) => Buffer.from(b64, "base64").toString("utf8");

// PD-122 / PD-542: the HWP public specification requires its copyright notice in the product
// info / license notice UI, manual/help, and license/source files (never in everyday editing UI).
// It names the company, so the exact sentence is the only text the hygiene guard lets carry that
// name, and only in the files listed here. Any other occurrence of the name, in these files or
// elsewhere, is still reported. Commit messages get no exception.
export const NOTICE_EXCEPTIONS = [
  {
    // "본 제품은 …의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다." (rhwp-studio ko.ts)
    textB64: "67O4IOygnO2SiOydgCDtlZzquIDqs7zsu7Ttk6jthLDsnZgg7ZWc6riAIOusuOyEnCDtjIzsnbwoLmh3cCkg6rO16rCcIOusuOyEnOulvCDssLjqs6DtlZjsl6wg6rCc67Cc7ZWY7JiA7Iq164uI64ukLg==",
    files: [
      "crates/consorsoffice-app/ui/index.html",
      "docs-site/src/content/docs/project/license.md",
      "THIRD_PARTY_NOTICES.md",
      "apps/hwp-studio/src/upstream/i18n/locales/ko.ts",
    ],
  },
  {
    // English HWP public-spec notice (rhwp-studio en.ts) for the English manual license page only.
    textB64: "VGhpcyBwcm9kdWN0IHdhcyBkZXZlbG9wZWQgd2l0aCByZWZlcmVuY2UgdG8gSGFuY29tJ3MgcHVibGljIGRvY3VtZW50YXRpb24gb2YgdGhlIEhhbmd1bCBkb2N1bWVudCBmaWxlIGZvcm1hdCAoLmh3cCku",
    files: [
      "docs-site/src/content/docs/en/project/license.md",
      "apps/hwp-studio/src/upstream/i18n/locales/en.ts",
    ],
  },
];

// The registered HWPX MIME type (`application/vnd.<company>.hwpx`) is a standard identifier that file
// associations must spell out, so that exact token is allowed in the files that really use it. Any other
// use of the short name, in these files or elsewhere, is still reported. Commit messages get no exception.
export const MIME_EXCEPTIONS = [
  {
    tokenB64: "YXBwbGljYXRpb24vdm5kLmhhbmNvbS5od3B4",
    files: [
      "crates/consorsoffice-desktop/tauri.conf.json",
      "crates/consorsoffice-desktop/linux/consorsoffice.desktop",
      "scripts/desktop-file-associations.mjs",
      "docs/rhwp-integration-design.md",
    ],
  },
];

// PD-141 (QA 2026-11-09): a Mac may resolve `.hwp`/`.hwpx` to the UTI another company's app declares, and
// then only a handler that lists that UTI is offered "Open With" and gets Quick Look. So exactly these two
// reverse-domain identifiers are allowed, only in the files that list them and only as whole tokens.
// Any other use, in these files or elsewhere, is still reported. Commit messages get no exception.
export const UTI_EXCEPTIONS = [
  {
    tokensB64: ["Y29tLmhhbmNvbS5od3A=", "Y29tLmhhbmNvbS5od3B4"],
    files: [
      "crates/consorsoffice-desktop/tauri.conf.json",
      "apps/quicklook/Resources/Preview/Info.plist",
      "apps/quicklook/Resources/Thumbnail/Info.plist",
      "scripts/desktop-file-associations.mjs",
    ],
  },
];

// PD-485: THIRD_PARTY_NOTICES.md is the sole license-notice file exempt from external brand mentions
// (such as format-sample attributions already recorded there). AI/local-only traces and other prohibited
// terms stay blocked in THIRD_PARTY_NOTICES.md, and commit messages get no exception.
export const THIRD_PARTY_NOTICE_BRAND_EXCEPTIONS = [
  {
    tokenB64: "QXBwbGUgUGFnZXM=",
    files: ["THIRD_PARTY_NOTICES.md"],
  },
];

/** The exact MIME tokens that `rel` (root-relative, forward slashes) may carry. */
export function allowedMimeTokens(rel) {
  return MIME_EXCEPTIONS.filter((entry) => entry.files.includes(rel)).map((entry) => decode(entry.tokenB64));
}

/** The exact UTI tokens that `rel` (root-relative, forward slashes) may carry. */
export function allowedUtiTokens(rel) {
  return UTI_EXCEPTIONS.filter((entry) => entry.files.includes(rel)).flatMap((entry) => entry.tokensB64.map(decode));
}

/** The exact notice sentences that `rel` (root-relative, forward slashes) may carry. */
export function allowedNotices(rel) {
  return NOTICE_EXCEPTIONS.filter((entry) => entry.files.includes(rel)).map((entry) => decode(entry.textB64));
}

/** The exact third-party license-notice brand tokens that `rel` may carry. */
export function allowedThirdPartyNoticeBrands(rel) {
  return THIRD_PARTY_NOTICE_BRAND_EXCEPTIONS.filter((entry) => entry.files.includes(rel)).map((entry) => decode(entry.tokenB64));
}

/** Patterns that match `content` of the tracked file `rel` once its allowed notice sentences, MIME tokens and UTI tokens are set aside. */
export function prohibitedPatternsIn(rel, content) {
  let rest = content;
  for (const notice of [...allowedNotices(rel), ...allowedMimeTokens(rel), ...allowedThirdPartyNoticeBrands(rel)]) rest = rest.split(notice).join("");
  // nosemgrep: detect-non-literal-regexp uti는 이 리포가 허용 목록으로 고정한 식별자이고 점(.)을 이스케이프해 쓴다
  for (const uti of allowedUtiTokens(rel)) rest = rest.replace(new RegExp(`${uti.replaceAll(".", "\\.")}(?![\\w.-])`, "g"), "");
  return PROHIBITED_PATTERNS.filter((pattern) => pattern.test(rest));
}
