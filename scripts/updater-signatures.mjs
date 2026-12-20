/**
 * Minisign verification for the updater artifacts (PD-522): the public key comes from the desktop
 * configuration (`plugins.updater.pubkey`), never from a second copy in a script. A signature file is
 * the base64 text the bundler writes next to a package: an untrusted comment, the Ed25519 signature
 * packet (optionally prehashed with BLAKE2b-512), the trusted comment and the global signature over
 * the signature packet and trusted comment.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../crates/consorsoffice-desktop/tauri.conf.json",
);
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const PUBLIC_KEY_BYTES = 2 + 8 + 32;
const SIGNATURE_BYTES = 2 + 8 + 64;
const GLOBAL_SIGNATURE_BYTES = 64;

function decodeBase64(text, label) {
  const compact = String(text).replace(/[\r\n]/g, "");
  if (!BASE64_PATTERN.test(compact)) throw new Error(`${label} is not base64`);
  const bytes = Buffer.from(compact, "base64");
  if (bytes.length === 0) throw new Error(`${label} is empty`);
  return bytes;
}

function ed25519Key(publicKey) {
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey]),
    format: "der",
    type: "spki",
  });
}

function verifyEd25519(message, signature, keyObject) {
  try {
    return crypto.verify(null, message, keyObject, signature);
  } catch {
    return false;
  }
}

/** Parses the base64 configuration value into the Ed25519 key and key id it names. */
export function decodeUpdaterPublicKey(encoded) {
  const bytes = decodeBase64(encoded, "updater public key");
  const text = bytes.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.startsWith("untrusted comment: ")) {
    throw new Error("updater public key has no untrusted comment");
  }
  const packet = decodeBase64(lines[1] ?? "", "updater public key packet");
  if (packet.length !== PUBLIC_KEY_BYTES) {
    throw new Error(`updater public key packet must be ${PUBLIC_KEY_BYTES} bytes, found ${packet.length}`);
  }
  const algorithm = packet.subarray(0, 2).toString("ascii");
  if (algorithm !== "Ed") {
    throw new Error(`unsupported updater public key algorithm '${algorithm}'`);
  }
  const keyId = packet.subarray(2, 10);
  const publicKey = packet.subarray(10, 42);
  return { keyId, publicKey, keyObject: ed25519Key(publicKey) };
}

/** Reads the shipped updater public key from the desktop configuration. */
export function readUpdaterPublicKey(configPath = DEFAULT_CONFIG_PATH) {
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const encoded = config?.plugins?.updater?.pubkey;
  if (typeof encoded !== "string" || encoded.length === 0) {
    throw new Error(`${configPath} has no plugins.updater.pubkey`);
  }
  return decodeUpdaterPublicKey(encoded);
}

/** Parses one `.sig` file (outer base64 of the text signature box). */
export function parseMinisignSignature(encoded) {
  const text = decodeBase64(encoded, "signature").toString("utf8");
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.startsWith("untrusted comment: ")) {
    throw new Error("signature has no untrusted comment");
  }
  const packet = decodeBase64(lines[1] ?? "", "signature packet");
  if (packet.length !== SIGNATURE_BYTES) {
    throw new Error(`signature packet must be ${SIGNATURE_BYTES} bytes, found ${packet.length}`);
  }
  const algorithm = packet.subarray(0, 2).toString("ascii");
  if (algorithm !== "Ed" && algorithm !== "ED") {
    throw new Error(`unsupported signature algorithm '${algorithm}'`);
  }
  const trustedLine = lines[2] ?? "";
  if (!trustedLine.startsWith("trusted comment: ")) {
    throw new Error("signature has no trusted comment");
  }
  const globalSignature = decodeBase64(lines[3] ?? "", "trusted comment signature");
  if (globalSignature.length !== GLOBAL_SIGNATURE_BYTES) {
    throw new Error(`trusted comment signature must be ${GLOBAL_SIGNATURE_BYTES} bytes, found ${globalSignature.length}`);
  }
  return {
    algorithm,
    keyId: packet.subarray(2, 10),
    signature: packet.subarray(10, 74),
    trustedComment: trustedLine.slice("trusted comment: ".length),
    globalSignature,
  };
}

/** The version field of a trusted comment, or null when the signature carries none. */
export function versionOfTrustedComment(trustedComment) {
  const field = String(trustedComment).split("\t").find((part) => part.startsWith("version:"));
  return field?.slice("version:".length) ?? null;
}

/**
 * Verifies a signature over the exact package bytes with the updater public key. Returns the trusted
 * comment. Prehashed signatures hash the package with BLAKE2b-512 first; legacy signatures cover the
 * raw bytes. The trusted comment is covered by the second Ed25519 signature.
 */
export function verifyMinisignSignature({ message, signature, publicKey }) {
  const decodedKey = typeof publicKey === "string" ? decodeUpdaterPublicKey(publicKey) : publicKey;
  const parsed = parseMinisignSignature(signature);
  if (!Buffer.from(parsed.keyId).equals(decodedKey.keyId)) {
    throw new Error(
      `signature key id ${parsed.keyId.toString("hex")} does not match updater public key ${decodedKey.keyId.toString("hex")}`,
    );
  }
  const bytes = Buffer.isBuffer(message) ? message : Buffer.from(message);
  const signedMessage =
    parsed.algorithm === "ED" ? crypto.createHash("blake2b512").update(bytes).digest() : bytes;
  if (!verifyEd25519(signedMessage, parsed.signature, decodedKey.keyObject)) {
    throw new Error("signature verification failed");
  }
  const commentMessage = Buffer.concat([parsed.signature, Buffer.from(parsed.trustedComment, "utf8")]);
  if (!verifyEd25519(commentMessage, parsed.globalSignature, decodedKey.keyObject)) {
    throw new Error("trusted comment signature verification failed");
  }
  return parsed.trustedComment;
}
