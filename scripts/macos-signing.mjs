#!/usr/bin/env node
// Developer ID signing and notarization pipeline (PD-692).
//   node scripts/macos-signing.mjs setup
//   node scripts/macos-signing.mjs preflight
//   node scripts/macos-signing.mjs notarize --app <ConsorsOffice.app> --dmg <file.dmg> [--dry-run]
//   node scripts/macos-signing.mjs cleanup
// The ad-hoc identity ("-" or unset APPLE_SIGNING_IDENTITY) keeps the current PD-094/PD-143/PD-658
// behavior: setup records the mode and exits without touching the keychain or the notarization service.
// With a Developer ID identity the setup validates every credential first, imports the certificate into
// a temporary keychain, writes the API key with owner-only permissions and runs the identity preflight.
// Notarization signs the disk image itself, submits the app archive and the disk image with the API key,
// requires the Accepted status, staples and validates both tickets and runs the Gatekeeper assessment.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync, chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const AD_HOC_IDENTITY = "-";
export const AD_HOC_MODE = "ad-hoc";
export const DEVELOPER_ID_MODE = "developer-id";
export const MODE_ENV = "APPLE_SIGNING_MODE";
export const NOTARY_KEY_PATH_ENV = "CONSORSOFFICE_NOTARY_KEY_PATH";
export const SIGNING_KEYCHAIN_ENV = "CONSORSOFFICE_SIGNING_KEYCHAIN";
export const SIGNING_TEMP_DIR_ENV = "CONSORSOFFICE_SIGNING_TEMP_DIR";
export const PREVIOUS_KEYCHAINS_ENV = "CONSORSOFFICE_SIGNING_PREVIOUS_KEYCHAINS";
const TEMP_DIR_PREFIX = "consorsoffice-macos-signing-";
const SECURITY_FIND_IDENTITY = ["find-identity", "-v", "-p", "codesigning"];

function textOf(value) {
  return String(value ?? "").trim();
}

function outputOf(result) {
  return `${result?.stdout ?? ""}${result?.stderr ?? ""}`.trim();
}

/** Default command runner: bounded to the workflow step timeout by the parent process. */
export function defaultRun(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

/**
 * Reads the signing mode and credential shape without touching the keychain or the filesystem.
 * An empty or "-" identity is the ad-hoc default and never reports problems.
 */
export function readSigningConfig(env = process.env, { requireKeyPath = true } = {}) {
  const identity = textOf(env.APPLE_SIGNING_IDENTITY);
  if (!identity || identity === AD_HOC_IDENTITY) {
    return { mode: AD_HOC_MODE, identity: AD_HOC_IDENTITY, problems: [] };
  }
  const problems = [];
  if (!identity.startsWith("Developer ID Application: ")) {
    problems.push("APPLE_SIGNING_IDENTITY must name a Developer ID Application identity");
  }
  const teamId = textOf(env.APPLE_TEAM_ID);
  if (!/^[A-Z0-9]{10}$/.test(teamId)) problems.push("APPLE_TEAM_ID must be a 10-character team identifier");
  const apiKeyId = textOf(env.APPLE_API_KEY_ID);
  if (!/^[A-Z0-9]{10}$/.test(apiKeyId)) problems.push("APPLE_API_KEY_ID must be a 10-character key identifier");
  const apiIssuer = textOf(env.APPLE_API_ISSUER);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(apiIssuer)) {
    problems.push("APPLE_API_ISSUER must be an issuer UUID");
  }
  const notaryKeyPath = textOf(env[NOTARY_KEY_PATH_ENV]);
  if (requireKeyPath && !notaryKeyPath) {
    problems.push(`${NOTARY_KEY_PATH_ENV} is not set; run the signing setup step first`);
  }
  return {
    mode: DEVELOPER_ID_MODE,
    identity,
    teamId,
    apiKeyId,
    apiIssuer,
    notaryKeyPath,
    signingKeychain: textOf(env[SIGNING_KEYCHAIN_ENV]),
    problems,
  };
}

/** Problems of the certificate and API key secrets required by `setup` in Developer ID mode. */
export function validateSetupEnvironment(config, env = process.env) {
  const problems = [...config.problems];
  if (!textOf(env.APPLE_CERTIFICATE)) problems.push("APPLE_CERTIFICATE is required for Developer ID signing");
  if (!String(env.APPLE_CERTIFICATE_PASSWORD ?? "")) {
    problems.push("APPLE_CERTIFICATE_PASSWORD is required for Developer ID signing");
  }
  const apiKey = String(env.APPLE_API_KEY ?? "").trim();
  if (!apiKey) problems.push("APPLE_API_KEY is required for API key notarization");
  else if (!apiKey.includes("-----BEGIN PRIVATE KEY-----")) {
    problems.push("APPLE_API_KEY must contain a PKCS#8 private key in PEM form");
  }
  return problems;
}

/** Problems of the API key file: it must exist, be non-empty and stay owner-only. */
export function checkNotaryKeyFile(path) {
  if (!path) return [`${NOTARY_KEY_PATH_ENV} is not set`];
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return [`notary API key file is missing: ${path}`];
  }
  const problems = [];
  if (!stat.isFile()) problems.push(`notary API key is not a regular file: ${path}`);
  if (stat.size === 0) problems.push(`notary API key file is empty: ${path}`);
  if ((stat.mode & 0o077) !== 0) problems.push(`notary API key file must not be group or world accessible: ${path}`);
  return problems;
}

/** Parses the `codesign -dv --verbose=4` text form. */
export function parseSignatureDetails(output) {
  const text = String(output ?? "");
  const authorities = [...text.matchAll(/^Authority=(.+)$/gm)].map((match) => match[1].trim());
  const team = text.match(/^TeamIdentifier=(.+)$/m)?.[1].trim() ?? "";
  const flags = text.match(/flags=0x[0-9a-fA-F]+\(([^)]*)\)/)?.[1] ?? "";
  return {
    authorities,
    teamIdentifier: team === "not set" ? "" : team,
    flags,
    runtime: flags.split(",").map((part) => part.trim()).includes("runtime"),
  };
}

/** Developer ID authority, Team ID and hardened runtime problems for one signature. */
export function checkDeveloperIdSignature(output, { teamId = "", requireRuntime = true } = {}) {
  const details = typeof output === "string" ? parseSignatureDetails(output) : output;
  const problems = [];
  if (!details.authorities.some((authority) => authority.startsWith("Developer ID Application: "))) {
    problems.push("signature is not from a Developer ID Application authority");
  }
  if (!details.teamIdentifier) problems.push("signature has no TeamIdentifier");
  else if (teamId && details.teamIdentifier !== teamId) {
    problems.push(`signature TeamIdentifier is ${details.teamIdentifier}, expected ${teamId}`);
  }
  if (requireRuntime && !details.runtime) problems.push("signature is not using the hardened runtime");
  return problems;
}

/** Parses the identity listing; the exact configured identity must be present. */
export function parseFindIdentityOutput(output, identity) {
  const text = String(output ?? "");
  if (!text.includes(identity) || !text.includes("Developer ID Application:")) {
    return [`signing identity was not found in the keychain: ${identity}`];
  }
  return [];
}

/** Parses the JSON result of a notary submission and requires the Accepted status. */
export function parseNotaryResult(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { status: "", id: "", problems: ["notarization output is not JSON"] };
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { status: "", id: "", problems: ["notarization output is not valid JSON"] };
  }
  const status = typeof parsed?.status === "string" ? parsed.status : "";
  const id = typeof parsed?.id === "string" ? parsed.id : "";
  const problems = [];
  if (status !== "Accepted") {
    const suffix = id ? ` (id ${id})` : "";
    problems.push(`notarization status is ${JSON.stringify(status || "missing")}, expected "Accepted"${suffix}`);
  }
  return { status, id, problems };
}

/** Ordered commands for app notarization, dmg signing/notarization and the staple/Gatekeeper gates. */
export function planNotarization(config, { app, dmg, zipPath }) {
  const notarySubmit = (target) => [
    "notarytool", "submit", target,
    "--key", config.notaryKeyPath,
    "--key-id", config.apiKeyId,
    "--issuer", config.apiIssuer,
    "--wait", "--output-format", "json",
  ];
  const notaryCheck = (result) => parseNotaryResult(result.stdout).problems;
  return [
    { label: "archive the app for notarization", command: "ditto", args: ["-c", "-k", "--keepParent", app, zipPath] },
    { label: "notarize the app", command: "xcrun", args: notarySubmit(zipPath), checkResult: notaryCheck },
    { label: "staple the app ticket", command: "xcrun", args: ["stapler", "staple", app] },
    { label: "validate the app ticket", command: "xcrun", args: ["stapler", "validate", app] },
    { label: "assess the app with Gatekeeper", command: "spctl", args: ["--assess", "--type", "execute", "--verbose=4", app] },
    { label: "sign the dmg", command: "codesign", args: ["--force", "--sign", config.identity, "--timestamp", dmg] },
    { label: "verify the dmg signature", command: "codesign", args: ["--verify", "--strict", dmg] },
    { label: "notarize the dmg", command: "xcrun", args: notarySubmit(dmg), checkResult: notaryCheck },
    { label: "staple the dmg ticket", command: "xcrun", args: ["stapler", "staple", dmg] },
    { label: "validate the dmg ticket", command: "xcrun", args: ["stapler", "validate", dmg] },
    {
      label: "assess the dmg with Gatekeeper",
      command: "spctl",
      args: ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=4", dmg],
    },
  ];
}

function redact(text, secrets) {
  let value = String(text ?? "");
  for (const secret of [...new Set(secrets.filter((entry) => typeof entry === "string" && entry.length > 0))]
    .sort((a, b) => b.length - a.length)) {
    value = value.split(secret).join("<redacted>");
  }
  return value;
}

function quoteArg(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:@=+,%-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

function formatStep(step, secrets) {
  return `${step.command} ${step.args.map((arg) => quoteArg(redact(arg, secrets))).join(" ")}`;
}

/** Runs or prints a step plan. A failed step stops the plan immediately. */
export function runPlan(steps, { run = defaultRun, dryRun = false, log = () => {}, secrets = [] } = {}) {
  if (dryRun) {
    for (const step of steps) log(`[macos-signing] dry-run: ${formatStep(step, secrets)}`);
    return { dryRun: true, results: [] };
  }
  const results = [];
  for (const step of steps) {
    log(`[macos-signing] ${step.label}`);
    const result = run(step.command, step.args);
    if (result?.error) throw new Error(`${step.label}: ${redact(result.error.message, secrets)}`);
    if (result?.status !== 0) {
      throw new Error(`${step.label} failed (exit ${result?.status ?? "unknown"}): ${redact(outputOf(result), secrets)}`);
    }
    if (typeof step.checkResult === "function") {
      const problems = step.checkResult(result);
      if (problems.length > 0) throw new Error(`${step.label} failed: ${redact(problems.join("; "), secrets)}`);
    }
    results.push(result);
  }
  return { dryRun: false, results };
}

/** Keychain commands that import the certificate into a temporary keychain. */
export function planKeychainSetup({ keychain, certPath, password, certificatePassword, previousKeychains = [] }) {
  return [
    { label: "create temporary keychain", command: "security", args: ["create-keychain", "-p", password, keychain] },
    { label: "limit the keychain lock timeout", command: "security", args: ["set-keychain-settings", "-lut", "21600", keychain] },
    { label: "unlock the temporary keychain", command: "security", args: ["unlock-keychain", "-p", password, keychain] },
    {
      label: "import the Developer ID certificate",
      command: "security",
      args: [
        "import", certPath, "-P", certificatePassword,
        "-T", "/usr/bin/codesign", "-T", "/usr/bin/security", "-k", keychain,
      ],
    },
    {
      label: "allow codesign key access",
      command: "security",
      args: ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychain],
    },
    {
      label: "use the temporary keychain for signing",
      command: "security",
      args: ["list-keychains", "-d", "user", "-s", keychain, ...previousKeychains],
    },
  ];
}

/** Parses `security list-keychains -d user` lines into plain paths. */
export function parseKeychainListOutput(output) {
  return String(output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

/** Preflight for Developer ID mode: key file, identity in the keychain and notarization tools. */
export function preflightDeveloperId(config, { run = defaultRun, requireKeyFile = true, checkTools = true } = {}) {
  const problems = [...config.problems];
  if (requireKeyFile) problems.push(...checkNotaryKeyFile(config.notaryKeyPath));
  if (problems.length > 0) return problems;
  const identityArgs = [...SECURITY_FIND_IDENTITY];
  if (config.signingKeychain) identityArgs.push(config.signingKeychain);
  const identityResult = run("security", identityArgs);
  if (identityResult.status !== 0) {
    problems.push(`security find-identity failed: ${outputOf(identityResult)}`);
  } else {
    problems.push(...parseFindIdentityOutput(outputOf(identityResult), config.identity));
  }
  if (checkTools) {
    for (const tool of ["notarytool", "stapler"]) {
      const found = run("xcrun", ["--find", tool]);
      if (found.status !== 0) problems.push(`xcrun could not find ${tool}: ${outputOf(found)}`);
    }
  }
  return problems;
}

function writeGithubEnv(env, entries) {
  if (!env.GITHUB_ENV) return;
  const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}`).join("\n");
  appendFileSync(env.GITHUB_ENV, `${lines}\n`, "utf8");
}

/**
 * Imports the certificate into a temporary keychain and runs the preflight. In ad-hoc mode it writes
 * the mode and returns without running any command.
 */
export function executeSetup(env = process.env, { run = defaultRun, log = () => {} } = {}) {
  const config = readSigningConfig(env, { requireKeyPath: false });
  if (config.mode === AD_HOC_MODE) {
    writeGithubEnv(env, { [MODE_ENV]: AD_HOC_MODE });
    log("[macos-signing] ad-hoc mode: Developer ID signing and notarization are not configured");
    return { mode: AD_HOC_MODE, problems: [] };
  }
  const problems = validateSetupEnvironment(config, env);
  if (problems.length > 0) throw new Error(`macOS signing preflight failed:\n  - ${problems.join("\n  - ")}`);

  const certBase64 = String(env.APPLE_CERTIFICATE).replace(/\s+/g, "");
  let certBytes = Buffer.alloc(0);
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(certBase64)) certBytes = Buffer.from(certBase64, "base64");
  if (certBytes.length === 0) throw new Error("macOS signing preflight failed:\n  - APPLE_CERTIFICATE is not valid base64");

  const workDir = mkdtempSync(join(tmpdir(), TEMP_DIR_PREFIX));
  chmodSync(workDir, 0o700);
  const keychain = join(workDir, "signing.keychain-db");
  const certPath = join(workDir, "certificate.p12");
  const keyPath = join(workDir, `AuthKey_${config.apiKeyId}.p8`);
  writeFileSync(certPath, certBytes, { mode: 0o600 });
  chmodSync(certPath, 0o600);
  writeFileSync(keyPath, `${String(env.APPLE_API_KEY).trim()}\n`, { mode: 0o600 });
  chmodSync(keyPath, 0o600);

  const previousResult = run("security", ["list-keychains", "-d", "user"]);
  const previousKeychains = previousResult?.status === 0 ? parseKeychainListOutput(previousResult.stdout) : [];
  writeGithubEnv(env, {
    [SIGNING_TEMP_DIR_ENV]: workDir,
    [SIGNING_KEYCHAIN_ENV]: keychain,
    [PREVIOUS_KEYCHAINS_ENV]: JSON.stringify(previousKeychains),
  });

  const password = randomBytes(24).toString("hex");
  const secrets = [password, String(env.APPLE_CERTIFICATE_PASSWORD), String(env.APPLE_API_KEY)];
  const steps = planKeychainSetup({
    keychain,
    certPath,
    password,
    certificatePassword: String(env.APPLE_CERTIFICATE_PASSWORD),
    previousKeychains,
  });
  runPlan(steps, { run, log, secrets });
  rmSync(certPath, { force: true });

  const ready = { ...config, notaryKeyPath: keyPath, signingKeychain: keychain, problems: [] };
  const preflightProblems = preflightDeveloperId(ready, { run, requireKeyFile: true });
  if (preflightProblems.length > 0) {
    throw new Error(`macOS signing preflight failed:\n  - ${preflightProblems.join("\n  - ")}`);
  }
  writeGithubEnv(env, {
    [MODE_ENV]: DEVELOPER_ID_MODE,
    [NOTARY_KEY_PATH_ENV]: keyPath,
    [SIGNING_KEYCHAIN_ENV]: keychain,
    [SIGNING_TEMP_DIR_ENV]: workDir,
    [PREVIOUS_KEYCHAINS_ENV]: JSON.stringify(previousKeychains),
  });
  log(`[macos-signing] Developer ID preflight passed for ${config.identity} (${config.teamId})`);
  return { mode: DEVELOPER_ID_MODE, identity: config.identity, teamId: config.teamId };
}

/** Runs the signing preflight without changing the keychain. */
export function executePreflight(env = process.env, { run = defaultRun, log = () => {} } = {}) {
  const config = readSigningConfig(env, { requireKeyPath: true });
  if (config.mode === AD_HOC_MODE) {
    log("[macos-signing] ad-hoc mode: Developer ID signing and notarization are not configured");
    return { mode: AD_HOC_MODE, problems: [] };
  }
  const problems = preflightDeveloperId(config, { run });
  if (problems.length > 0) throw new Error(`macOS signing preflight failed:\n  - ${problems.join("\n  - ")}`);
  log(`[macos-signing] Developer ID preflight passed for ${config.identity} (${config.teamId})`);
  return { mode: DEVELOPER_ID_MODE, identity: config.identity, teamId: config.teamId };
}

/** Removes only the temporary keychain directory created by setup and restores the keychain list. */
export function executeCleanup(env = process.env, { run = defaultRun, log = () => {} } = {}) {
  const keychain = textOf(env[SIGNING_KEYCHAIN_ENV]);
  const tempDir = textOf(env[SIGNING_TEMP_DIR_ENV]);
  if (!keychain && !tempDir) return { cleaned: false };
  const previousJson = textOf(env[PREVIOUS_KEYCHAINS_ENV]);
  if (previousJson) {
    try {
      const previous = JSON.parse(previousJson);
      if (Array.isArray(previous) && previous.every((entry) => typeof entry === "string") && previous.length > 0) {
        const restore = run("security", ["list-keychains", "-d", "user", "-s", ...previous]);
        if (restore?.status !== 0) log(`[macos-signing] warning: could not restore keychain list: ${outputOf(restore)}`);
      }
    } catch {
      log("[macos-signing] warning: previous keychain list could not be parsed");
    }
  }
  if (keychain && existsSync(keychain)) {
    const removed = run("security", ["delete-keychain", keychain]);
    if (removed?.status !== 0) log(`[macos-signing] warning: could not delete temporary keychain: ${outputOf(removed)}`);
  }
  if (tempDir && basename(tempDir).startsWith(TEMP_DIR_PREFIX) && existsSync(tempDir)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return { cleaned: true };
}

export function parseNotarizeArgs(args) {
  let app = "";
  let dmg = "";
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--app" || arg === "--dmg") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a path`);
      if (arg === "--app") app = value;
      else dmg = value;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!app || !dmg) throw new Error("usage: macos-signing.mjs notarize --app <ConsorsOffice.app> --dmg <file.dmg> [--dry-run]");
  return { app, dmg, dryRun };
}

/** Notarizes, staples and Gatekeeper-checks the app and dmg; dry-run prints the plan without commands. */
export function executeNotarize(env = process.env, args = [], { run = defaultRun, log = () => {} } = {}) {
  const { app, dmg, dryRun } = parseNotarizeArgs(args);
  const config = readSigningConfig(env, { requireKeyPath: true });
  if (config.mode === AD_HOC_MODE) {
    throw new Error("notarize requires Developer ID mode; ad-hoc builds are not notarized (PD-692)");
  }
  const appPath = resolve(app);
  const dmgPath = resolve(dmg);
  const problems = [...config.problems, ...checkNotaryKeyFile(config.notaryKeyPath)];
  if (!existsSync(appPath)) problems.push(`missing app bundle: ${appPath}`);
  if (!existsSync(dmgPath)) problems.push(`missing dmg: ${dmgPath}`);
  if (problems.length > 0) throw new Error(`macOS notarization preflight failed:\n  - ${problems.join("\n  - ")}`);

  if (dryRun) {
    const zipPath = join(tmpdir(), `${basename(appPath)}.notarize.zip`);
    runPlan(planNotarization(config, { app: appPath, dmg: dmgPath, zipPath }), { dryRun: true, log });
    return { dryRun: true };
  }
  const preflightProblems = preflightDeveloperId(config, { run });
  if (preflightProblems.length > 0) {
    throw new Error(`macOS notarization preflight failed:\n  - ${preflightProblems.join("\n  - ")}`);
  }
  const workDir = mkdtempSync(join(tmpdir(), "consorsoffice-notarize-"));
  try {
    const zipPath = join(workDir, `${basename(appPath)}.zip`);
    runPlan(planNotarization(config, { app: appPath, dmg: dmgPath, zipPath }), { run, log });
    log(`[macos-signing] notarized, stapled and Gatekeeper-assessed ${basename(dmgPath)}`);
    return { dryRun: false };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "setup") {
    executeSetup(process.env, { log: console.log });
  } else if (command === "preflight") {
    executePreflight(process.env, { log: console.log });
  } else if (command === "notarize") {
    executeNotarize(process.env, rest, { log: console.log });
  } else if (command === "cleanup") {
    executeCleanup(process.env, { log: console.warn });
  } else {
    console.error("usage: macos-signing.mjs <setup|preflight|notarize|cleanup> [options]");
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`[macos-signing] ${err.message}`);
    process.exit(1);
  }
}
