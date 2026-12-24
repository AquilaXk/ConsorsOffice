import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AD_HOC_MODE, DEVELOPER_ID_MODE, MODE_ENV, NOTARY_KEY_PATH_ENV, PREVIOUS_KEYCHAINS_ENV, SIGNING_KEYCHAIN_ENV,
  SIGNING_TEMP_DIR_ENV, checkDeveloperIdSignature, checkNotaryKeyFile, executeCleanup, executeNotarize,
  executePreflight, executeSetup, parseFindIdentityOutput, parseKeychainListOutput, parseNotaryResult,
  parseNotarizeArgs, parseSignatureDetails, planKeychainSetup, planNotarization, preflightDeveloperId,
  readSigningConfig, runPlan, validateSetupEnvironment,
} from "./macos-signing.mjs";
import { checkDeveloperIdGate } from "./verify-macos-bundle.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const VALID_IDENTITY = "Developer ID Application: Example (ABCDE12345)";
const VALID_ENV = {
  APPLE_SIGNING_IDENTITY: VALID_IDENTITY,
  APPLE_TEAM_ID: "ABCDE12345",
  APPLE_API_KEY_ID: "KEYID12345",
  APPLE_API_ISSUER: "12345678-1234-1234-1234-1234567890ab",
};

function result(overrides = {}) {
  return { status: 0, stdout: "", stderr: "", error: null, ...overrides };
}

function withTempKey(content = "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n", mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "macos-signing-test-"));
  const key = join(dir, "AuthKey.p8");
  writeFileSync(key, content, { mode });
  chmodSync(key, mode);
  return { dir, key };
}

function parseEnvFile(path) {
  const env = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  return env;
}

test("ad-hoc is the default mode and needs no signing or notarization credentials (PD-692)", () => {
  assert.deepEqual(readSigningConfig({}), { mode: AD_HOC_MODE, identity: "-", problems: [] });
  assert.deepEqual(readSigningConfig({ APPLE_SIGNING_IDENTITY: "-" }), { mode: AD_HOC_MODE, identity: "-", problems: [] });
  const envFile = join(mkdtempSync(join(tmpdir(), "macos-signing-env-")), "github_env");
  writeFileSync(envFile, "");
  try {
    let calls = 0;
    const env = { GITHUB_ENV: envFile };
    const outcome = executeSetup(env, {
      run: () => {
        calls += 1;
        throw new Error("ad-hoc setup must not run commands");
      },
      log: () => {},
    });
    assert.equal(outcome.mode, AD_HOC_MODE);
    assert.equal(calls, 0);
    assert.match(readFileSync(envFile, "utf8"), /^APPLE_SIGNING_MODE=ad-hoc$/m);
    const preflight = executePreflight(env, { run: () => assert.fail("ad-hoc preflight must not run commands") });
    assert.equal(preflight.mode, AD_HOC_MODE);
  } finally {
    rmSync(join(envFile, ".."), { recursive: true, force: true });
  }
});

test("Developer ID mode validates the identity, team, API key id, issuer UUID and key path", () => {
  const missing = readSigningConfig({ APPLE_SIGNING_IDENTITY: VALID_IDENTITY });
  assert.equal(missing.mode, DEVELOPER_ID_MODE);
  const joined = missing.problems.join("\n");
  for (const name of ["APPLE_TEAM_ID", "APPLE_API_KEY_ID", "APPLE_API_ISSUER", NOTARY_KEY_PATH_ENV]) {
    assert.match(joined, new RegExp(name));
  }
  const valid = readSigningConfig({ ...VALID_ENV, [NOTARY_KEY_PATH_ENV]: "/tmp/key.p8" });
  assert.deepEqual(valid.problems, []);
  assert.equal(valid.teamId, "ABCDE12345");
  assert.equal(valid.apiIssuer, VALID_ENV.APPLE_API_ISSUER);
  const wrongShape = readSigningConfig({
    APPLE_SIGNING_IDENTITY: "Developer ID Installer: Example (ABCDE12345)",
    APPLE_TEAM_ID: "short",
    APPLE_API_KEY_ID: "lowercase!",
    APPLE_API_ISSUER: "not-a-uuid",
    [NOTARY_KEY_PATH_ENV]: "/tmp/key.p8",
  });
  const problems = wrongShape.problems.join("\n");
  assert.match(problems, /Developer ID Application identity/);
  assert.match(problems, /10-character team identifier/);
  assert.match(problems, /10-character key identifier/);
  assert.match(problems, /issuer UUID/);
});

test("setup secrets are validated without echoing the certificate password or API key", () => {
  const config = readSigningConfig(VALID_ENV, { requireKeyPath: false });
  const empty = validateSetupEnvironment(config, VALID_ENV);
  assert.match(empty.join("\n"), /APPLE_CERTIFICATE is required/);
  assert.match(empty.join("\n"), /APPLE_CERTIFICATE_PASSWORD is required/);
  assert.match(empty.join("\n"), /APPLE_API_KEY is required/);
  const badKey = validateSetupEnvironment(config, {
    ...VALID_ENV,
    APPLE_CERTIFICATE: "ZmFrZQ==",
    APPLE_CERTIFICATE_PASSWORD: "certificate-password-value",
    APPLE_API_KEY: "not-a-private-key-value",
  });
  assert.match(badKey.join("\n"), /PKCS#8 private key/);
  assert.doesNotMatch(badKey.join("\n"), /certificate-password-value|not-a-private-key-value/);
});

test("the notary key file must exist, be non-empty and stay owner-only", () => {
  const { dir, key } = withTempKey("key", 0o600);
  try {
    assert.deepEqual(checkNotaryKeyFile(key), []);
    chmodSync(key, 0o644);
    assert.match(checkNotaryKeyFile(key).join("\n"), /group or world accessible/);
    chmodSync(key, 0o600);
    writeFileSync(key, "");
    assert.match(checkNotaryKeyFile(key).join("\n"), /empty/);
    assert.match(checkNotaryKeyFile(join(dir, "missing.p8")).join("\n"), /missing/);
    assert.match(checkNotaryKeyFile("").join("\n"), new RegExp(NOTARY_KEY_PATH_ENV));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preflight requires the exact identity in the keychain and the notarization tools", () => {
  const { dir, key } = withTempKey();
  try {
    const config = readSigningConfig({ ...VALID_ENV, [NOTARY_KEY_PATH_ENV]: key });
    const calls = [];
    const okRun = (command, args) => {
      calls.push([command, ...args]);
      if (command === "security") return result({ stdout: `  1) ABC "${VALID_IDENTITY}"\n  1 valid identities found\n` });
      if (command === "xcrun") return result({ stdout: `/usr/bin/${args[1]}\n` });
      throw new Error(`unexpected ${command}`);
    };
    assert.deepEqual(preflightDeveloperId(config, { run: okRun }), []);
    assert.ok(calls.some((call) => call[0] === "security" && call.slice(1).join(" ") === "find-identity -v -p codesigning"));
    assert.ok(calls.some((call) => call[0] === "xcrun" && call[1] === "--find" && call[2] === "notarytool"));
    assert.ok(calls.some((call) => call[0] === "xcrun" && call[1] === "--find" && call[2] === "stapler"));

    const missingIdentity = preflightDeveloperId(config, {
      run: (command, args) => command === "security" ? result({ stdout: "0 valid identities found" }) : result({ stdout: args[1] }),
    });
    assert.match(missingIdentity.join("\n"), /identity was not found/);

    const securityFailed = preflightDeveloperId(config, {
      run: () => result({ status: 1, stderr: "keychain locked" }),
    });
    assert.match(securityFailed.join("\n"), /security find-identity failed: keychain locked/);

    const toolsMissing = preflightDeveloperId(config, {
      run: (command, args) => {
        if (command === "security") return result({ stdout: `  1) ABC "${VALID_IDENTITY}"` });
        return args[1] === "notarytool" ? result({ status: 1, stderr: "not found" }) : result({ stdout: "/usr/bin/stapler" });
      },
    });
    assert.match(toolsMissing.join("\n"), /could not find notarytool/);

    const keyPermissions = preflightDeveloperId(config, {
      run: () => result({ stdout: `  1) ABC "${VALID_IDENTITY}"` }),
    });
    assert.deepEqual(parseFindIdentityOutput(`  1) ABC "${VALID_IDENTITY}"`, VALID_IDENTITY), []);
    assert.deepEqual(keyPermissions, []);
    chmodSync(key, 0o644);
    assert.match(preflightDeveloperId(config, { run: okRun }).join("\n"), /group or world accessible/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Developer ID signature parsing requires authority, matching Team ID and hardened runtime", () => {
  const valid = [
    "Executable=/tmp/App.app/Contents/MacOS/App",
    "CodeDirectory v=20400 size=1 flags=0x10000(runtime) hashes=1 location=embedded",
    "Authority=Developer ID Application: Example (ABCDE12345)",
    "Authority=Developer ID Certification Authority",
    "Authority=Apple Root CA",
    "TeamIdentifier=ABCDE12345",
  ].join("\n");
  const details = parseSignatureDetails(valid);
  assert.equal(details.teamIdentifier, "ABCDE12345");
  assert.equal(details.runtime, true);
  assert.equal(details.authorities.length, 3);
  assert.deepEqual(checkDeveloperIdSignature(valid, { teamId: "ABCDE12345" }), []);
  assert.deepEqual(checkDeveloperIdSignature(valid, { teamId: "ABCDE12345", requireRuntime: false }), []);

  const adHoc = "CodeDirectory v=20400 flags=0x2(adhoc) hashes=1\nSignature=adhoc\nTeamIdentifier=not set";
  assert.match(checkDeveloperIdSignature(adHoc, { teamId: "ABCDE12345" }).join("\n"), /not from a Developer ID Application authority/);
  assert.match(checkDeveloperIdSignature(adHoc, { teamId: "ABCDE12345" }).join("\n"), /no TeamIdentifier/);
  assert.match(checkDeveloperIdSignature(adHoc, { teamId: "ABCDE12345" }).join("\n"), /hardened runtime/);

  const wrongTeam = valid.replace("TeamIdentifier=ABCDE12345", "TeamIdentifier=ZZZZZ99999");
  assert.match(checkDeveloperIdSignature(wrongTeam, { teamId: "ABCDE12345" }).join("\n"), /TeamIdentifier is ZZZZZ99999, expected ABCDE12345/);
  const noRuntime = valid.replace("0x10000(runtime)", "0x0");
  assert.match(checkDeveloperIdSignature(noRuntime, { teamId: "ABCDE12345" }).join("\n"), /hardened runtime/);
  assert.deepEqual(checkDeveloperIdSignature(noRuntime, { teamId: "ABCDE12345", requireRuntime: false }), []);
});

test("Developer ID gate fails on each missing app or dmg signature, staple or Gatekeeper check", () => {
  const okDetails = [
    "CodeDirectory v=20400 flags=0x10000(runtime) hashes=1",
    "Authority=Developer ID Application: Example (ABCDE12345)",
    "TeamIdentifier=ABCDE12345",
  ].join("\n");
  const dmgDetails = [
    "CodeDirectory v=20400 flags=0x0 hashes=1",
    "Authority=Developer ID Application: Example (ABCDE12345)",
    "TeamIdentifier=ABCDE12345",
  ].join("\n");
  const makeRun = (overrides = {}) => {
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args]);
      const key = `${command} ${args.join(" ")}`;
      for (const [pattern, answer] of Object.entries(overrides)) {
        if (key.includes(pattern)) return answer;
      }
      if (command === "codesign" && args[0] === "-dv") {
        return result({ stdout: args.at(-1).endsWith(".dmg") ? dmgDetails : okDetails });
      }
      return result();
    };
    return { run, calls };
  };
  const base = { app: "/tmp/ConsorsOffice.app", dmg: "/tmp/ConsorsOffice.dmg", teamId: "ABCDE12345" };
  const ok = makeRun();
  assert.deepEqual(checkDeveloperIdGate({ ...base, run: ok.run }), []);
  const commands = ok.calls.map((call) => call.join(" "));
  for (const expected of [
    "codesign -dv --verbose=4 /tmp/ConsorsOffice.app",
    "xcrun stapler validate /tmp/ConsorsOffice.app",
    "spctl --assess --type execute --verbose=4 /tmp/ConsorsOffice.app",
    "codesign --verify --strict /tmp/ConsorsOffice.dmg",
    "xcrun stapler validate /tmp/ConsorsOffice.dmg",
    "spctl --assess --type open --context context:primary-signature --verbose=4 /tmp/ConsorsOffice.dmg",
  ]) {
    assert.ok(commands.includes(expected), `runs ${expected}`);
  }

  assert.match(checkDeveloperIdGate({ ...base, teamId: "", run: makeRun().run }).join("\n"), /needs --team-id/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "codesign -dv --verbose=4 /tmp/ConsorsOffice.app": result({ status: 1, stderr: "bad signature" }) }).run }).join("\n"), /codesign -dv --verbose=4 failed: bad signature/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "codesign -dv --verbose=4 /tmp/ConsorsOffice.app": result({ stdout: dmgDetails }) }).run }).join("\n"), /hardened runtime/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "stapler validate /tmp/ConsorsOffice.app": result({ status: 1, stderr: "no ticket" }) }).run }).join("\n"), /app stapler validate failed: no ticket/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "spctl --assess --type execute": result({ status: 3, stderr: "rejected" }) }).run }).join("\n"), /app spctl assess failed: rejected/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "codesign --verify --strict /tmp/ConsorsOffice.dmg": result({ status: 1, stderr: "unsigned dmg" }) }).run }).join("\n"), /dmg codesign --verify --strict failed: unsigned dmg/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "codesign -dv --verbose=4 /tmp/ConsorsOffice.dmg": result({ stdout: "no authority" }) }).run }).join("\n"), /dmg: signature is not from a Developer ID Application authority/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "stapler validate /tmp/ConsorsOffice.dmg": result({ status: 1, stderr: "no dmg ticket" }) }).run }).join("\n"), /dmg stapler validate failed: no dmg ticket/);
  assert.match(checkDeveloperIdGate({ ...base, run: makeRun({ "spctl --assess --type open": result({ status: 3, stderr: "rejected dmg" }) }).run }).join("\n"), /dmg spctl assess failed: rejected dmg/);
});

test("notarization plan signs the dmg itself and gates API key status, staple and Gatekeeper", () => {
  const config = { ...readSigningConfig({ ...VALID_ENV, [NOTARY_KEY_PATH_ENV]: "/tmp/AuthKey.p8" }), notaryKeyPath: "/tmp/AuthKey.p8" };
  const plan = planNotarization(config, {
    app: "/tmp/ConsorsOffice.app",
    dmg: "/tmp/ConsorsOffice.dmg",
    zipPath: "/tmp/ConsorsOffice.zip",
  });
  const lines = plan.map((step) => `${step.command} ${step.args.join(" ")}`);
  assert.match(lines[0], /^ditto -c -k --keepParent \/tmp\/ConsorsOffice\.app \/tmp\/ConsorsOffice\.zip$/);
  assert.match(lines[1], /^xcrun notarytool submit \/tmp\/ConsorsOffice\.zip --key \/tmp\/AuthKey\.p8 --key-id KEYID12345 --issuer 12345678-1234-1234-1234-1234567890ab --wait --output-format json$/);
  assert.match(lines[2], /^xcrun stapler staple \/tmp\/ConsorsOffice\.app$/);
  assert.match(lines[3], /^xcrun stapler validate \/tmp\/ConsorsOffice\.app$/);
  assert.match(lines[4], /^spctl --assess --type execute --verbose=4 \/tmp\/ConsorsOffice\.app$/);
  assert.match(lines[5], /^codesign --force --sign Developer ID Application: Example \(ABCDE12345\) --timestamp \/tmp\/ConsorsOffice\.dmg$/);
  assert.match(lines[6], /^codesign --verify --strict \/tmp\/ConsorsOffice\.dmg$/);
  assert.match(lines[7], /^xcrun notarytool submit \/tmp\/ConsorsOffice\.dmg --key /);
  assert.match(lines[8], /^xcrun stapler staple \/tmp\/ConsorsOffice\.dmg$/);
  assert.match(lines[9], /^xcrun stapler validate \/tmp\/ConsorsOffice\.dmg$/);
  assert.match(lines[10], /^spctl --assess --type open --context context:primary-signature --verbose=4 \/tmp\/ConsorsOffice\.dmg$/);
  assert.ok(plan.filter((step) => step.command === "xcrun" && step.args[0] === "notarytool").every((step) => typeof step.checkResult === "function"));
});

test("notary output requires the Accepted status, not only a zero exit code", () => {
  assert.deepEqual(parseNotaryResult('{"id":"abc-123","status":"Accepted"}').problems, []);
  const invalid = parseNotaryResult('{"id":"abc-123","status":"Invalid"}');
  assert.equal(invalid.status, "Invalid");
  assert.match(invalid.problems.join("\n"), /status is "Invalid", expected "Accepted" \(id abc-123\)/);
  assert.match(parseNotaryResult("not json").problems.join("\n"), /not JSON/);
  assert.match(parseNotaryResult("{broken}").problems.join("\n"), /not valid JSON/);
});

test("step execution stops at the first failure and redacts secrets from plans and errors", () => {
  const logs = [];
  let calls = 0;
  runPlan([
    { label: "first", command: "fake", args: ["--password", "secret-value"] },
    { label: "second", command: "fake", args: ["ok"] },
  ], {
    dryRun: true,
    secrets: ["secret-value"],
    log: (line) => logs.push(line),
  });
  assert.equal(calls, 0);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /<redacted>/);
  assert.doesNotMatch(logs.join("\n"), /secret-value/);

  const failure = () => {
    calls += 1;
    return result({ status: 1, stderr: "failed with secret-value" });
  };
  assert.throws(() => runPlan([
    { label: "first", command: "fake", args: ["secret-value"] },
    { label: "second", command: "fake", args: [] },
  ], { run: failure, secrets: ["secret-value"] }), (err) => {
    assert.match(err.message, /first failed \(exit 1\)/);
    assert.match(err.message, /<redacted>/);
    assert.doesNotMatch(err.message, /secret-value/);
    return true;
  });
  assert.equal(calls, 1, "the second step must not run after a failure");

  const invalidNotary = { label: "notarize", command: "xcrun", args: [], checkResult: (out) => parseNotaryResult(out.stdout).problems };
  assert.throws(() => runPlan([invalidNotary], {
    run: () => result({ stdout: '{"id":"abc","status":"Invalid"}' }),
  }), /notarize failed: notarization status is "Invalid"/);
});

test("notarize refuses ad-hoc mode and reports missing app, dmg or key before any command", () => {
  const adHoc = { APPLE_SIGNING_IDENTITY: "-" };
  assert.throws(() => executeNotarize(adHoc, ["--app", "/tmp/App.app", "--dmg", "/tmp/App.dmg"], {
    run: () => assert.fail("ad-hoc notarize must not run commands"),
  }), /ad-hoc builds are not notarized/);

  const { dir, key } = withTempKey();
  try {
    const env = { ...VALID_ENV, [NOTARY_KEY_PATH_ENV]: key };
    assert.throws(() => executeNotarize(env, ["--app", join(dir, "missing.app"), "--dmg", join(dir, "missing.dmg")], {
      run: () => assert.fail("missing paths must fail before commands"),
    }), (err) => {
      assert.match(err.message, /missing app bundle/);
      assert.match(err.message, /missing dmg/);
      return true;
    });
    chmodSync(key, 0o644);
    assert.throws(() => executeNotarize(env, ["--app", dir, "--dmg", key], {
      run: () => assert.fail("unsafe key permissions must fail before commands"),
    }), /group or world accessible/);

    const app = join(dir, "ConsorsOffice.app");
    const dmg = join(dir, "ConsorsOffice.dmg");
    writeFileSync(app, "app");
    writeFileSync(dmg, "dmg");
    chmodSync(key, 0o600);
    const logs = [];
    const outcome = executeNotarize(env, ["--app", app, "--dmg", dmg, "--dry-run"], {
      run: () => assert.fail("dry-run must not execute commands"),
      log: (line) => logs.push(line),
    });
    assert.deepEqual(outcome, { dryRun: true });
    assert.equal(logs.length, 11);
    assert.ok(logs.every((line) => line.includes("dry-run:")));
    assert.match(logs.join("\n"), /notarytool submit/);
    assert.match(logs.join("\n"), /codesign --force --sign/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notarize parse args rejects incomplete or unknown flags", () => {
  assert.deepEqual(parseNotarizeArgs(["--app", "A.app", "--dmg", "A.dmg", "--dry-run"]), {
    app: "A.app", dmg: "A.dmg", dryRun: true,
  });
  assert.throws(() => parseNotarizeArgs(["--app", "A.app"]), /usage:/);
  assert.throws(() => parseNotarizeArgs(["--app", "--dmg", "A.dmg"]), /needs a path/);
  assert.throws(() => parseNotarizeArgs(["--other"]), /unknown argument/);
});

test("setup imports the certificate into a temporary keychain, redacts secrets and cleanup restores state", () => {
  const dir = mkdtempSync(join(tmpdir(), "macos-signing-setup-test-"));
  const envFile = join(dir, "github_env");
  writeFileSync(envFile, "");
  const apiKey = "-----BEGIN PRIVATE KEY-----\nfake-private-key-body\n-----END PRIVATE KEY-----";
  const certPassword = "certificate-password-secret";
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    const line = `${command} ${args.join(" ")}`;
    if (line === "security list-keychains -d user") {
      return result({ stdout: '    "/Users/example/Library/Keychains/login.keychain-db"\n' });
    }
    if (command === "security" && args[0] === "create-keychain") {
      writeFileSync(args[3], "fake-keychain");
      return result();
    }
    if (command === "security" && args[0] === "find-identity") {
      return result({ stdout: `  1) ABC "${VALID_IDENTITY}"\n  1 valid identities found\n` });
    }
    if (command === "xcrun" && args[0] === "--find") return result({ stdout: `/usr/bin/${args[1]}\n` });
    return result();
  };
  const logs = [];
  try {
    const env = {
      GITHUB_ENV: envFile,
      APPLE_SIGNING_IDENTITY: VALID_IDENTITY,
      APPLE_TEAM_ID: "ABCDE12345",
      APPLE_API_KEY_ID: "KEYID12345",
      APPLE_API_ISSUER: "12345678-1234-1234-1234-1234567890ab",
      APPLE_CERTIFICATE: Buffer.from("fake-p12-bytes").toString("base64"),
      APPLE_CERTIFICATE_PASSWORD: certPassword,
      APPLE_API_KEY: apiKey,
    };
    const outcome = executeSetup(env, { run, log: (line) => logs.push(line) });
    assert.equal(outcome.mode, DEVELOPER_ID_MODE);
    const written = parseEnvFile(envFile);
    assert.equal(written[MODE_ENV], DEVELOPER_ID_MODE);
    const keyPath = written[NOTARY_KEY_PATH_ENV];
    const keychain = written[SIGNING_KEYCHAIN_ENV];
    const tempDir = written[SIGNING_TEMP_DIR_ENV];
    assert.ok(keyPath && keyPath.endsWith("AuthKey_KEYID12345.p8"));
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(keyPath, "utf8"), `${apiKey}\n`);
    assert.equal(statSync(tempDir).mode & 0o777, 0o700);
    assert.equal(written[PREVIOUS_KEYCHAINS_ENV], JSON.stringify(["/Users/example/Library/Keychains/login.keychain-db"]));
    assert.deepEqual(
      Object.keys(written).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      [MODE_ENV, NOTARY_KEY_PATH_ENV, PREVIOUS_KEYCHAINS_ENV, SIGNING_KEYCHAIN_ENV, SIGNING_TEMP_DIR_ENV].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      "GITHUB_ENV receives only the fixed setup keys, with no injected environment entries",
    );
    const envText = readFileSync(envFile, "utf8");
    for (const line of envText.split("\n").filter(Boolean)) {
      assert.match(line, /^[A-Z0-9_]+=/, "each GITHUB_ENV line is one KEY=value entry");
    }
    for (const secret of [certPassword, apiKey, "fake-private-key-body", Buffer.from("fake-p12-bytes").toString("base64")]) {
      assert.equal(envText.includes(secret), false, "GITHUB_ENV never receives a secret value");
    }
    assert.ok(calls.some((call) => call[0] === "security" && call[1] === "import" && call.includes("-P") && call.includes(certPassword)));
    assert.ok(calls.some((call) => call[0] === "security" && call[1] === "list-keychains" && call.includes("/Users/example/Library/Keychains/login.keychain-db")));
    assert.ok(calls.some((call) => call[0] === "security" && call[1] === "find-identity" && call.includes(keychain)));
    const logText = logs.join("\n");
    assert.doesNotMatch(logText, new RegExp(certPassword));
    assert.doesNotMatch(logText, /fake-private-key-body/);
    assert.equal(existsTempFile(join(tempDir, "certificate.p12")), false, "the p12 copy is removed after import");

    const cleanupLogs = [];
    const cleanupCalls = [];
    const cleanupRun = (command, args) => {
      cleanupCalls.push([command, ...args]);
      return result();
    };
    const cleaned = executeCleanup(written, { run: cleanupRun, log: (line) => cleanupLogs.push(line) });
    assert.deepEqual(cleaned, { cleaned: true });
    assert.ok(cleanupCalls.some((call) => call[0] === "security" && call[1] === "list-keychains" && call.includes("/Users/example/Library/Keychains/login.keychain-db")));
    assert.ok(cleanupCalls.some((call) => call[0] === "security" && call[1] === "delete-keychain" && call[2] === keychain));
    assert.equal(existsTempFile(tempDir), false, "the temporary signing directory is removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function existsTempFile(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

test("setup fails closed before creating a keychain when secrets are incomplete", () => {
  let calls = 0;
  const env = { APPLE_SIGNING_IDENTITY: VALID_IDENTITY, APPLE_TEAM_ID: "ABCDE12345", APPLE_API_KEY_ID: "KEYID12345", APPLE_API_ISSUER: "12345678-1234-1234-1234-1234567890ab" };
  assert.throws(() => executeSetup(env, {
    run: () => {
      calls += 1;
      return result();
    },
  }), /macOS signing preflight failed[\s\S]*APPLE_CERTIFICATE is required/);
  assert.equal(calls, 0);
});

test("keychain setup commands keep the password out of the plan text and preserve previous keychains", () => {
  const steps = planKeychainSetup({
    keychain: "/tmp/signing.keychain-db",
    certPath: "/tmp/certificate.p12",
    password: "keychain-password-value",
    certificatePassword: "certificate-password-value",
    previousKeychains: ["/Users/example/Library/Keychains/login.keychain-db"],
  });
  const logs = [];
  runPlan(steps, {
    dryRun: true,
    secrets: ["keychain-password-value", "certificate-password-value"],
    log: (line) => logs.push(line),
  });
  const text = logs.join("\n");
  assert.match(text, /security create-keychain -p '<redacted>' \/tmp\/signing\.keychain-db/);
  assert.match(text, /security import \/tmp\/certificate\.p12 -P '<redacted>'/);
  assert.match(text, /security list-keychains -d user -s \/tmp\/signing\.keychain-db \/Users\/example\/Library\/Keychains\/login\.keychain-db/);
  assert.doesNotMatch(text, /keychain-password-value|certificate-password-value/);
  assert.deepEqual(parseKeychainListOutput('    "/a/b.keychain-db"\n    "/c/d.keychain-db"\n'), ["/a/b.keychain-db", "/c/d.keychain-db"]);
});

test("the workflows wire the signing pipeline while keeping the ad-hoc default (PD-692)", () => {
  const release = read(".github/workflows/release.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  const fullGate = release.slice(release.indexOf("  full-gate:"), release.indexOf("  release-macos:"));
  for (const [name, text] of [["release-macos", releaseMacos], ["ci-full.yml", ciFull]]) {
    const identityLines = text.split("\n").filter((line) => /^\s+APPLE_SIGNING_IDENTITY:\s+\$\{\{/.test(line));
    assert.ok(identityLines.length > 0, `${name} passes the signing identity`);
    for (const line of identityLines) {
      assert.match(line, /secrets\.APPLE_SIGNING_IDENTITY \|\| '-' \}\}/, `${name} falls back to the ad-hoc identity "-"`);
    }
    for (const secret of [
      "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_TEAM_ID",
      "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER",
    ]) {
      assert.match(text, new RegExp(`secrets\\.${secret}\\b`), `${name} passes ${secret} only in step env`);
    }
    assert.doesNotMatch(text, /^\s+APPLE_ID:/m, `${name} uses API key notarization, not password credentials`);
    assert.doesNotMatch(text, /^\s+APPLE_PASSWORD:/m, `${name} uses API key notarization, not password credentials`);
    assert.match(text, /node scripts\/macos-signing\.mjs setup/);
    assert.match(text, /node scripts\/macos-signing\.mjs cleanup/);
    assert.match(text, /scripts\/macos-signing\.mjs notarize --app/);
    assert.match(text, /--require-developer-id --team-id "\$APPLE_TEAM_ID"/);
  }
  assert.match(releaseMacos, /if: env\.APPLE_SIGNING_MODE == 'developer-id'/);
  assert.match(ciFull, /if: steps\.paths\.outputs\.run == 'true' && env\.APPLE_SIGNING_MODE == 'developer-id'/);
  assert.match(ciFull, /workflow_call:[\s\S]*?secrets:[\s\S]*?APPLE_CERTIFICATE:[\s\S]*?APPLE_API_ISSUER:/);
  for (const secret of [
    "APPLE_SIGNING_IDENTITY", "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_TEAM_ID",
    "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER",
  ]) {
    assert.match(fullGate, new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`), `full-gate forwards ${secret}`);
  }
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal("signingIdentity" in conf.bundle.macOS, false, "the signing identity stays out of the committed config");
  const quicklookBuild = read("scripts/build-quicklook-macos.mjs");
  assert.match(quicklookBuild, /process\.env\.APPLE_SIGNING_IDENTITY \|\| "-"/);
  assert.match(quicklookBuild, /identity === "-" \? \["--timestamp=none"\] : \["--timestamp"\]/);
  assert.match(quicklookBuild, /"--options", "runtime", "--entitlements", entitlements/);
  const readme = read("README.md");
  assert.match(readme, /Apple Developer ID로 서명·공증하지 않아/);
  assert.match(readme, /xattr -dr com\.apple\.quarantine/);
});

test("the policy and developer docs record the wired Developer ID pipeline and pending live verification (PD-692)", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-692:");
  assert.ok(at > 0, "PD-692 is recorded in the policy decisions");
  assert.equal(policy.indexOf("## PD-692:"), policy.lastIndexOf("## PD-692:"), "PD-692 is unique");
  const section = policy.slice(at);
  for (const token of [
    "APPLE_SIGNING_IDENTITY", "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_TEAM_ID",
    "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER", "security find-identity", "notarytool",
    "stapler", "spctl", "--dry-run", "publish=false", "미확인", "PD-658",
  ]) {
    assert.ok(section.includes(token), `PD-692 names ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  for (const token of [
    "macos-signing.mjs", "security find-identity", "notarytool", "stapler", "spctl",
    "--require-developer-id", "--dry-run", "PD-692", "미확인",
  ]) {
    assert.ok(development.includes(token), `DEVELOPMENT names ${token}`);
  }
  assert.match(read("docs/architecture.md"), /PD-692/);
  assert.match(read("scripts/verify-macos-bundle.mjs"), /--require-developer-id/);
  assert.match(read("scripts/verify-quicklook-bundle.mjs"), /checkDeveloperIdSignature\(details\.stdout \+ details\.stderr/);
});
