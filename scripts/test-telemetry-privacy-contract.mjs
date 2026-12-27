// Telemetry and privacy contract: the documented network paths, update-check request, API-key
// storage, placeholder-masking limits, and local-only diagnostics stay pinned to the source.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function collectFiles(dir, extensions, skipDirs = new Set()) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      out.push(...collectFiles(path.join(dir, entry.name), extensions, skipDirs));
      continue;
    }
    if (extensions.has(path.extname(entry.name))) out.push(path.join(dir, entry.name));
  }
  return out;
}

function printLines(rel) {
  return read(rel)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(eprintln!|println!|dbg!|log::|tracing::)/.test(line));
}

test("privacy notices list only copilot requests and the daily update check, and pin the update request", () => {
  const privacyKo = read("docs-site/src/content/docs/project/privacy.md");
  const privacyEn = read("docs-site/src/content/docs/en/project/privacy.md");
  for (const [label, text, tokens] of [
    [
      "ko privacy",
      privacyKo,
      [
        "네트워크는 아래 두 곳에만 씁니다.",
        "### 코파일럿 요청",
        "### 업데이트 확인",
        "하루 1회 이하로 조회합니다.",
        "`ConsorsOffice/<버전>`뿐입니다.",
        "HTTPS로만 연결하고 리다이렉트는 따라가지 않으며, 10초 안에 응답이 없으면 포기합니다.",
        "`update-check.json`",
        "업데이트 알림은 앱 메뉴에서 끌 수 있습니다.",
        "[코파일럿](/features/copilot/)",
      ],
    ],
    [
      "en privacy",
      privacyEn,
      [
        "The network is used in two places only.",
        "### Copilot requests",
        "### Update check",
        "at most once a day.",
        "`ConsorsOffice/<version>`.",
        "It connects over HTTPS only, follows no redirects, and gives up if there is no answer within 10 seconds.",
        "`update-check.json`",
        "You can turn the update notice off from the app menu.",
        "[Copilot](/en/features/copilot/)",
      ],
    ],
  ]) {
    for (const token of tokens) assert.ok(text.includes(token), `${label} mentions ${token}`);
    assert.equal(/telemetry|analytics|원격 측정/i.test(text), false, `${label} claims no telemetry collection`);
  }

  const update = read("crates/consorsoffice-desktop/src/update_check.rs");
  assert.match(update, /pub const RELEASES_API: &str =\s*\n?\s*"https:\/\//);
  assert.match(update, /pub const RELEASE_URL_PREFIX: &str = "https:\/\//);
  assert.ok(update.includes('format!("ConsorsOffice/{app_version}")'));
  assert.ok(update.includes('return url.scheme() == "https";'));
  assert.ok(update.includes("fetch_release(RELEASES_API, true, app_version)"));
  const requestStart = update.indexOf("let mut wire = String::with_capacity(256);");
  const requestEnd = update.indexOf("if https_only {", requestStart);
  assert.ok(requestStart > 0 && requestEnd > requestStart, "update request wire is built in one block");
  const requestWire = update.slice(requestStart, requestEnd);
  assert.ok(
    requestWire.includes(
      '"GET {path_and_query} HTTP/1.1\\r\\nHost: {host_hdr}\\r\\nUser-Agent: {ua}\\r\\nAccept: {ACCEPT_HEADER}\\r\\nAccept-Encoding: identity\\r\\nConnection: close\\r\\n\\r\\n"',
    ),
    "the update request sends only the minimal fixed headers",
  );
  assert.equal(/\b(Cookie|Authorization|Referer|Origin|X-[A-Za-z-]+)\b/.test(requestWire), false);
  assert.ok(update.includes("if head.status == 404 {"));
  assert.ok(update.includes("if !(200..300).contains(&head.status)"));
  assert.ok(update.includes("if !self.active || !record.enabled || !record.is_due(now)"));
  const recordAt = update.indexOf("record.last_check = now;");
  const fetchAt = update.indexOf("let found = match fetch()?");
  assert.ok(recordAt > 0 && fetchAt > recordAt, "the attempt time is stored before the network fetch");
  assert.ok(update.includes("if !should_spawn_background_check(policy_res.as_ref().map_err(String::as_str), smoke_mode) {\n        return;\n    }"));
  assert.ok(update.includes("!smoke_mode"));
  assert.ok(update.includes("std::thread::spawn(move || {"));

  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.ok(html.includes('data-update-check-toggle="true"'));
  assert.ok(html.includes("업데이트 확인 알림"));
  assert.ok(read("crates/consorsoffice-app/ui/update-notice.js").includes('document.querySelectorAll("[data-update-check-toggle]")'));
  assert.ok(read("crates/consorsoffice-desktop/src/main.rs").includes("update_check::set_update_check"));
  const capabilities = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json")).permissions;
  for (const name of ["allow-get-update-notice", "allow-set-update-check", "allow-open-release-page", "allow-install-update"]) {
    assert.ok(capabilities.includes(name), `capability ${name} is granted`);
  }
  assert.equal(capabilities.some((name) => name.startsWith("updater:")), false);
});

test("shipped UI scripts make no remote network calls outside the local asset and IPC fetch", () => {
  const uiRoot = path.join(REPO, "crates/consorsoffice-app/ui");
  const files = collectFiles(uiRoot, new Set([".js", ".html"]), new Set(["vendor", "hwp-studio"]));
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    if (/\bfetch\s*\(|XMLHttpRequest|new WebSocket|navigator\.sendBeacon|new EventSource/.test(text)) {
      hits.push(path.relative(uiRoot, file).replaceAll("\\", "/"));
    }
    assert.equal(/console\.(log|warn|error|info|debug)\s*\(/.test(text), false, `${path.basename(file)} has no console logging`);
  }
  hits.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(hits, ["hwp-host.js", "ipc-transport.js"]);
  const hwpHost = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.ok(hwpHost.includes('env.fetch(studioSrc, { cache: "no-store" })'));
  const transport = read("crates/consorsoffice-app/ui/ipc-transport.js");
  assert.ok(transport.includes('host.fetch("/api/ipc", {'));
  assert.equal(/fetch\s*\(\s*["'`]https?:/.test(hwpHost), false);
  assert.equal(/fetch\s*\(\s*["'`]https?:/.test(transport), false);
});

test("API-key notices state the default memory-only rule and the opt-in operating-system keychain", () => {
  const privacyKo = read("docs-site/src/content/docs/project/privacy.md");
  const privacyEn = read("docs-site/src/content/docs/en/project/privacy.md");
  const copilotKo = read("docs-site/src/content/docs/features/copilot.mdx");
  const copilotEn = read("docs-site/src/content/docs/en/features/copilot.mdx");
  for (const [label, text] of [["ko privacy", privacyKo], ["ko copilot", copilotKo]]) {
    assert.ok(text.includes("API 키는 기본적으로 메모리에만 둡니다."), `${label} states the default`);
    assert.ok(text.includes("`시스템 키체인에 API 키 저장`"), `${label} names the opt-in`);
    assert.ok(text.includes("운영체제 키체인"), `${label} names the operating-system keychain`);
    assert.equal(text.includes("API 키는 메모리에만 둡니다."), false, `${label} drops the false memory-only claim`);
  }
  for (const [label, text] of [["en privacy", privacyEn], ["en copilot", copilotEn]]) {
    assert.ok(text.includes("API keys stay in memory by default."), `${label} states the default`);
    assert.ok(text.includes("`Save API keys in the system keychain`"), `${label} names the opt-in`);
    assert.ok(text.includes("operating system keychain"), `${label} names the operating-system keychain`);
    assert.equal(text.includes("API keys are kept in memory only."), false, `${label} drops the false memory-only claim`);
  }
  assert.ok(privacyKo.includes("끄면 저장한 키를 지웁니다. 평문 파일이나 웹 스토리지에는 저장하지 않습니다."));
  assert.ok(privacyEn.includes("turning it off deletes the stored keys. They are never written to plain files or web storage."));

  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("시스템 키체인 저장을 켠 경우에만 운영체제 키체인에 보관하고"));
  assert.ok(architecture.includes("`PD-498`"));
  const productSpec = read("docs/product-spec.md");
  assert.equal(productSpec.includes("메모리 전용 API 키"), false);
  assert.ok(productSpec.includes("기본 세션 메모리, 사용자 선택 시 OS 키체인"));

  const shared = read("crates/consorsoffice-desktop/src/copilot_shared.rs");
  const prefsStart = shared.indexOf("pub struct CopilotPrefsDisk {");
  const prefsEnd = shared.indexOf("\n}", prefsStart);
  assert.ok(prefsStart > 0 && prefsEnd > prefsStart, "CopilotPrefsDisk struct found");
  const prefsStruct = shared.slice(prefsStart, prefsEnd);
  assert.ok(prefsStruct.includes("pub keychain_enabled: bool,"));
  assert.ok(prefsStruct.includes("pub keychain_providers: Vec<String>,"));
  assert.equal(/api_key|keys_by_provider/.test(prefsStruct), false, "the disk prefs struct has no secret field");
  assert.ok(shared.includes("if prefs.keychain_enabled {"));
  assert.ok(shared.includes("keychain.get(provider)"));

  const keychain = read("crates/consorsoffice-desktop/src/copilot_keychain.rs");
  assert.ok(keychain.includes('pub const KEYCHAIN_SERVICE: &str = "com.aquilaxk.consorsoffice.copilot";'));
  assert.deepEqual(printLines("crates/consorsoffice-desktop/src/copilot_keychain.rs"), []);

  const prefs = read("crates/consorsoffice-app/ui/copilot-prefs.js");
  assert.ok(prefs.includes('Object.hasOwn(parsed, "apiKey")'));
  assert.ok(prefs.includes('Object.hasOwn(parsed, "keysByProvider")'));
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.ok(html.includes('id="copilot-keychain-toggle"'));
  assert.ok(html.includes("시스템 키체인에 API 키 저장"));
  assert.ok(fs.existsSync(path.join(REPO, "crates/consorsoffice-app/ui/copilot-keychain-ui.js")));
});

test("privacy notices describe text-only placeholder masking, image limits, and the one-turn resend control", () => {
  const privacyKo = read("docs-site/src/content/docs/project/privacy.md");
  const privacyEn = read("docs-site/src/content/docs/en/project/privacy.md");
  const copilotKo = read("docs-site/src/content/docs/features/copilot.mdx");
  const copilotEn = read("docs-site/src/content/docs/en/features/copilot.mdx");
  for (const [label, text] of [["ko privacy", privacyKo], ["ko copilot", copilotKo]]) {
    assert.ok(text.includes("글에 있는 개인정보를 로컬에서 자리표시자로 바꾸고"), `${label} scopes masking to text`);
    assert.ok(text.includes("첨부 이미지 안의 글자는 가리지 않습니다."), `${label} states the image limit`);
    assert.ok(text.includes("`원문으로 다시 보내기`를 누르면 그 한 턴만 가리지 않고 보냅니다."), `${label} states the one-turn override`);
  }
  for (const [label, text] of [["en privacy", privacyEn], ["en copilot", copilotEn]]) {
    assert.ok(text.includes("personal data in text is replaced with placeholders locally"), `${label} scopes masking to text`);
    assert.ok(text.includes("Text inside attached images is not masked."), `${label} states the image limit`);
    assert.ok(text.includes("`Resend original` sends that one turn without masking."), `${label} states the one-turn override`);
  }
  assert.ok(copilotKo.includes("[개인정보·오프라인](/project/privacy/)"));
  assert.ok(copilotEn.includes("[Privacy and offline](/en/project/privacy/)"));

  const llmClient = read("crates/consorsoffice-app/src/copilot/llm_client.rs");
  assert.ok(llmClient.includes("PiiMode::Optional => !is_loopback_target && !req.allow_pii_once,"));
  assert.ok(llmClient.includes("PiiMode::Mandatory | PiiMode::BlockEgress => !is_loopback_target,"));
  for (const call of [
    "vault.redact_text_sequential(&raw_context_block)",
    "vault.redact_history_sequential(&req.history)",
    "vault.redact_text_sequential(&raw_volatile_state)",
    "vault.redact_text_sequential(&raw_user_prompt)",
  ]) {
    assert.ok(llmClient.includes(call), `llm_client redacts ${call}`);
  }
  assert.ok(read("crates/consorsoffice-app/src/copilot/types.rs").includes("pub allow_pii_once: bool,"));
  assert.ok(read("crates/consorsoffice-app/ui/copilot-threads.js").includes("one-turn allowPiiOnce overrides"));
  assert.ok(read("crates/consorsoffice-app/ui/copilot-threads.js").includes("return { ...req, allowPiiOnce: true };"));
  assert.ok(read("crates/consorsoffice-app/ui/copilot-thread-view.js").includes("원문으로 다시 보내기"));
  assert.ok(read("crates/consorsoffice-app/ui/copilot-ui.js").includes("turn.allowPiiOnce = false;"));
  assert.ok(read("docs/policy-decisions.md").includes("이미지 안 개인정보는 텍스트 `PiiVault` 마스킹 대상이 아니다."));
});

test("diagnostic prints in the update and copilot paths carry no secrets or document data", () => {
  assert.deepEqual(printLines("crates/consorsoffice-desktop/src/copilot_keychain.rs"), []);
  assert.deepEqual(printLines("crates/consorsoffice-desktop/src/copilot_http.rs"), []);
  assert.deepEqual(printLines("crates/consorsoffice-desktop/src/copilot_shared.rs"), [
    'eprintln!("copilot-prefs: ignoring invalid disk prefs");',
  ]);
  assert.deepEqual(printLines("crates/consorsoffice-desktop/src/update_check.rs"), [
    'eprintln!("update check: {message}");',
  ]);
  const installLogs = printLines("crates/consorsoffice-desktop/src/update_install.rs");
  assert.deepEqual(installLogs, [
    'eprintln!("update download: {error}");',
    'eprintln!("update install: {error}");',
    'eprintln!("update check: {error}");',
  ]);
  for (const line of [
    ...printLines("crates/consorsoffice-desktop/src/copilot_shared.rs"),
    ...printLines("crates/consorsoffice-desktop/src/update_check.rs"),
    ...installLogs,
  ]) {
    assert.equal(/apiKey|api_key|keys_by_provider|authorization|body_json|prompt|raw_context|history/i.test(line), false);
  }
  const shared = read("crates/consorsoffice-desktop/src/copilot_shared.rs");
  assert.ok(shared.includes('eprintln!("copilot-prefs: ignoring invalid disk prefs");'));
  assert.equal(shared.includes("println!(\"{:?}\", prefs)"), false);
});
