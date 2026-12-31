// Local loopback OpenAI-compatible HTTP bridge for capturing real Copilot clips through `consorsoffice-app --serve`.
// `consorsoffice-app --serve` intentionally permits only loopback HTTP (`127.0.0.1` / `[::1]`) for model calls (HTTPS transport lives in the desktop shell).
// This bridge binds strictly to `127.0.0.1` and forwards OpenAI-compatible requests to Google's official OpenAI-compatible Gemini endpoint using a real
// API key from environment or repo-root `.env`, or points directly at a user-supplied loopback server (`EO_COPILOT_BASE_URL`).
// Never falls back to canned/fixture answers: missing credentials or invalid endpoints fail closed.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

export const DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview";
export const DEFAULT_GEMINI_OPENAI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const MAX_BRIDGE_REQUEST_BYTES = 512 * 1024;
export const MAX_BRIDGE_RESPONSE_BYTES = 512 * 1024;
const MAX_DOTENV_BYTES = 256 * 1024;
const UPSTREAM_TIMEOUT_MS = 60_000;
const KEY_ENV_NAMES = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_AI_API_KEY"];
const LOOPBACK_URL_RE = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(?:\/[^\s?#]*)?$/i;
const VALID_REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);

const REPLY_FIELD_SCHEMA = {
  type: "string",
  description: "사용자에게 먼저 스트리밍될 간결한 마크다운 요약 답변. 반드시 operations보다 먼저 작성한다.",
};

// Mirrors ConsorsOffice's native SHEET schema (`crates/consorsoffice-app/src/copilot/schema.rs`) so loopback-bridged
// Gemini requests receive the same structured output contract as the desktop Google provider (0 dropped ops, 1 turn).
export const SHEET_TURN_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "consorsoffice_sheet_turn",
    schema: {
      type: "object",
      properties: {
        reply: REPLY_FIELD_SCHEMA,
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: [
                  "sheet.write",
                  "sheet.format",
                  "sheet.chart",
                  "sheet.table",
                  "sheet.pivot",
                  "sheet.cond_format",
                  "sheet.sort_filter",
                  "sheet.structure",
                  "sheet.note",
                ],
              },
              sheet: { type: "string" },
              range: { type: "string" },
              cells: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    coord: { type: "string" },
                    raw: { type: "string" },
                    numFmt: { type: "string" },
                    bold: { type: "boolean" },
                    fill: { type: "string" },
                    color: { type: "string" },
                  },
                  required: ["coord", "raw"],
                },
              },
              fill: { type: "string" },
              color: { type: "string" },
              bold: { type: "boolean" },
              numFmt: { type: "string" },
              chartType: { type: "string", enum: ["column", "bar", "line", "pie", "scatter"] },
              dataRange: { type: "string" },
              title: { type: "string" },
              legend: { type: "string", enum: ["right", "bottom", "top", "left", "none"] },
              action: { type: "string" },
              tableName: { type: "string" },
              style: { type: "string" },
              totalRow: { type: "boolean" },
              preset: { type: "string" },
              value1: { type: "string" },
              value2: { type: "string" },
              coord: { type: "string" },
              text: { type: "string" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["reply", "operations"],
    },
  },
};

export const DOC_TURN_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "consorsoffice_doc_turn",
    schema: {
      type: "object",
      properties: {
        reply: REPLY_FIELD_SCHEMA,
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["doc.append", "doc.replace_paragraphs", "doc.replace_span"] },
              blocks: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    heading: { type: "integer" },
                    list: { type: "string", enum: ["bullet", "ordered", "task"] },
                    items: { type: "array", items: { type: "string" } },
                    table: {
                      type: "object",
                      properties: {
                        headerRow: { type: "boolean" },
                        rows: { type: "array", items: { type: "array", items: { type: "string" } } },
                      },
                      required: ["rows"],
                    },
                  },
                },
              },
              replacements: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    index: { type: "integer" },
                    text: { type: "string" },
                  },
                  required: ["index", "text"],
                },
              },
              startIndex: { type: "integer" },
              endIndex: { type: "integer" },
              index: { type: "integer" },
              search: { type: "string" },
              replace: { type: "string" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["reply", "operations"],
    },
  },
};

const SLIDE_ELEMENT_ITEM_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["textbox", "shape", "table", "chart"] },
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
    text: { type: "string" },
    title: { type: "string" },
    chartType: { type: "string", enum: ["column", "bar", "line", "pie"] },
    categories: { type: "array", items: { type: "string" } },
    series: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          values: { type: "array", items: { type: "number" } },
        },
        required: ["values"],
      },
    },
    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
    headerRow: { type: "boolean" },
  },
  required: ["kind"],
};

export const SLIDE_TURN_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "consorsoffice_slide_turn",
    schema: {
      type: "object",
      properties: {
        reply: REPLY_FIELD_SCHEMA,
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["slide.add", "slide.update", "slide.add_element"] },
              index: { type: "integer" },
              slideIndex: { type: "integer" },
              title: { type: "string" },
              body: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              notes: { type: "string" },
              elements: { type: "array", items: SLIDE_ELEMENT_ITEM_SCHEMA },
              element: SLIDE_ELEMENT_ITEM_SCHEMA,
            },
            required: ["kind"],
          },
        },
      },
      required: ["reply", "operations"],
    },
  },
};

export const BOARD_TURN_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "consorsoffice_board_turn",
    schema: {
      type: "object",
      properties: {
        reply: REPLY_FIELD_SCHEMA,
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["board.add_graph"] },
              direction: { type: "string", enum: ["TB", "LR"] },
              nodes: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", enum: ["shape", "text"] },
                    shape: { type: "string", enum: ["rect", "roundRect", "diamond", "ellipse"] },
                    text: { type: "string" },
                    fill: { type: "string" },
                  },
                  required: ["id", "text"],
                },
              },
              edges: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    from: { type: "string" },
                    to: { type: "string" },
                    label: { type: "string" },
                    style: { type: "string", enum: ["orthogonal", "curved"] },
                  },
                  required: ["from", "to"],
                },
              },
            },
            required: ["kind", "nodes"],
          },
        },
      },
      required: ["reply", "operations"],
    },
  },
};

export const BASE_TURN_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "consorsoffice_base_turn",
    schema: {
      type: "object",
      properties: {
        reply: REPLY_FIELD_SCHEMA,
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["base.add_field", "base.add_records", "base.update_records", "base.set_view"] },
              name: { type: "string" },
              fieldType: { type: "string", enum: ["text", "number", "checkbox", "select", "date"] },
              options: { type: "array", items: { type: "string" } },
              records: {
                type: "array",
                items: {
                  type: "object",
                },
              },
              view: { type: "string", enum: ["grid", "kanban", "calendar"] },
              groupField: { type: "string" },
              sortField: { type: "string" },
              sortDir: { type: "string", enum: ["asc", "desc"] },
              filterField: { type: "string" },
              filterOp: { type: "string", enum: ["contains", "eq", "neq", "gt", "gte", "lt", "lte", "empty", "notEmpty"] },
              filterValue: { type: "string" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["reply", "operations"],
    },
  },
};

const EDIT_MODE_RESPONSE_FORMATS = Object.freeze({
  SHEET: SHEET_TURN_RESPONSE_FORMAT,
  DOC: DOC_TURN_RESPONSE_FORMAT,
  HWP: DOC_TURN_RESPONSE_FORMAT,
  SLIDE: SLIDE_TURN_RESPONSE_FORMAT,
  BASE: BASE_TURN_RESPONSE_FORMAT,
  BOARD: BOARD_TURN_RESPONSE_FORMAT,
});

/** Detects the active Copilot edit module from system prompt text and returns its structured JSON response format (or null). */
export function responseFormatForChatRequest(parsed) {
  if (!Array.isArray(parsed?.messages)) return null;
  for (const msg of parsed.messages) {
    if (msg?.role !== "system" || typeof msg.content !== "string") continue;
    for (const [mod, format] of Object.entries(EDIT_MODE_RESPONSE_FORMATS)) {
      if (msg.content.includes(`편집 모드(${mod})`)) return format;
    }
  }
  return null;
}

/** Returns the default OpenAI-compat `reasoning_effort` for Gemini models to avoid long thinking dead-air in recorded clips. */
export function defaultReasoningEffortForModel(model, override = "") {
  const cleanOverride = String(override || "").trim().toLowerCase();
  if (cleanOverride) {
    if (!VALID_REASONING_EFFORTS.has(cleanOverride)) {
      throw new Error(`EO_GEMINI_REASONING_EFFORT must be one of: ${[...VALID_REASONING_EFFORTS].join(", ")}`);
    }
    return cleanOverride;
  }
  const lower = String(model || "").trim().toLowerCase();
  // Official Gemini OpenAI compatibility docs: reasoning_effort="none" disables thinking on Gemini 2.5 non-Pro models only.
  if (lower.includes("gemini-2.5") && !lower.includes("pro")) return "none";
  // Gemini 3 Flash / 3.1 Flash Lite support `minimal` thinking level, keeping live capture latency ~2-6 s instead of >30 s.
  if (lower.includes("gemini-3-flash") || lower.includes("gemini-3.1-flash-lite")) return "minimal";
  return "";
}

/** Parses a minimal `.env` file for a single allowlisted key name without logging or mutating `process.env`. */
export function readDotEnvValue(dotEnvPath, names) {
  if (!dotEnvPath || !fs.existsSync(dotEnvPath)) return null;
  const stat = fs.statSync(dotEnvPath);
  if (!stat.isFile()) return null;
  if (stat.size > MAX_DOTENV_BYTES) {
    throw new Error(`.env exceeds ${MAX_DOTENV_BYTES} bytes`);
  }
  const text = fs.readFileSync(dotEnvPath, "utf8");
  const found = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = stripped.indexOf("=");
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    if (!names.includes(key)) continue;
    let value = stripped.slice(eq + 1).trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      const closeIdx = value.indexOf(quote, 1);
      if (closeIdx > 0) value = value.slice(1, closeIdx);
    } else {
      // Strip trailing inline comments on unquoted values (e.g. KEY=value # note).
      value = value.replace(/\s+#.*$/, "").trim();
    }
    if (value) found.set(key, value);
  }
  for (const name of names) {
    if (found.has(name)) return { name, value: found.get(name) };
  }
  return null;
}

/** Validates that a custom local server URL is strictly plain HTTP on loopback (`127.0.0.1` or `[::1]`) with a valid port. */
export function validateLoopbackBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  const match = LOOPBACK_URL_RE.exec(trimmed);
  if (!match) {
    throw new Error("EO_COPILOT_BASE_URL must be a loopback HTTP URL (http://127.0.0.1:<port>/v1 or http://[::1]:<port>/v1)");
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("EO_COPILOT_BASE_URL port must be between 1 and 65535");
  }
  return trimmed;
}

/**
 * Resolves a real model connection from environment or repo-root `.env`.
 * Returns `{ mode: "local", baseUrl, model }` or `{ mode: "gemini", apiKey, keySource, model, upstreamBaseUrl }`, or `null` when unconfigured.
 */
export function resolveCopilotConnection({ env = process.env, repoRoot = process.cwd(), allowDotEnv = true } = {}) {
  const customBase = String(env.EO_COPILOT_BASE_URL || "").trim();
  if (customBase) {
    const baseUrl = validateLoopbackBaseUrl(customBase);
    const model = String(env.EO_COPILOT_MODEL || "").trim();
    if (!model) {
      throw new Error("EO_COPILOT_MODEL is required when EO_COPILOT_BASE_URL is set");
    }
    return { mode: "local", baseUrl, model };
  }

  for (const name of KEY_ENV_NAMES) {
    const val = String(env[name] || "").trim();
    if (val) {
      const model = String(env.EO_GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
      return {
        mode: "gemini",
        apiKey: val,
        keySource: `env:${name}`,
        model,
        reasoningEffort: defaultReasoningEffortForModel(model, env.EO_GEMINI_REASONING_EFFORT),
        upstreamBaseUrl: DEFAULT_GEMINI_OPENAI_BASE,
      };
    }
  }

  const fromFile = allowDotEnv ? readDotEnvValue(path.join(repoRoot, ".env"), KEY_ENV_NAMES) : null;
  if (fromFile) {
    const model = String(env.EO_GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
    return {
      mode: "gemini",
      apiKey: fromFile.value,
      keySource: `.env:${fromFile.name}`,
      model,
      reasoningEffort: defaultReasoningEffortForModel(model, env.EO_GEMINI_REASONING_EFFORT),
      upstreamBaseUrl: DEFAULT_GEMINI_OPENAI_BASE,
    };
  }

  return null;
}

/** Returns true when a real model connection is available in `env` or `.env`. Misconfigurations throw Fail-Closed. */
export function hasCopilotCredentials(options) {
  return resolveCopilotConnection(options) !== null;
}

function scrubSecret(text, secret) {
  const raw = String(text || "");
  return secret ? raw.split(secret).join("[REDACTED]") : raw;
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`request body exceeds ${maxBytes} bytes`);
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total).toString("utf8"));
    });
    req.on("error", fail);
  });
}

async function readBoundedResponseBody(response, maxBytes, signal) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      const err = new Error("upstream model response exceeded byte limit");
      err.statusCode = 502;
      throw err;
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  const onAbort = () => {
    void reader.cancel(signal.reason || new Error("upstream response timed out")).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) {
        const err = new Error("upstream response timed out");
        err.statusCode = 502;
        throw err;
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        const err = new Error("upstream response timed out");
        err.statusCode = 502;
        throw err;
      }
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel("response byte limit exceeded").catch(() => {});
        const err = new Error("upstream model response exceeded byte limit");
        err.statusCode = 502;
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

async function pipeBoundedSseStream({ upstream, res, secret, maxBytes, signal }) {
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const keepTail = Math.max(0, secret.length - 1);
  let total = 0;
  let carry = "";
  const onAbort = () => {
    void reader.cancel(signal.reason || new Error("upstream response timed out")).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    res.writeHead(upstream.status, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "close",
    });
    while (true) {
      if (signal?.aborted) {
        res.destroy(new Error("upstream response timed out"));
        return;
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        res.destroy(new Error("upstream response timed out"));
        return;
      }
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel("response byte limit exceeded").catch(() => {});
        res.destroy(new Error("upstream model response exceeded byte limit"));
        return;
      }
      const combined = carry + decoder.decode(chunk, { stream: true });
      const scrubbed = scrubSecret(combined, secret);
      if (keepTail > 0 && scrubbed.length > keepTail) {
        const emitLen = scrubbed.length - keepTail;
        res.write(scrubbed.slice(0, emitLen));
        carry = scrubbed.slice(emitLen);
      } else {
        carry = scrubbed;
      }
    }
    const tail = scrubSecret(carry + decoder.decode(), secret);
    if (tail) res.write(tail);
    res.end();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    Connection: "close",
  });
  res.end(body);
}

const BASE_RECORD_FIELDS = Object.freeze(["제목", "상태", "마감일", "금액", "우선순위"]);

/** Declares the BASE demo table fields on the record item schema so Gemini structured output keeps map keys. */
function withBaseRecordFields(format) {
  const records = format?.json_schema?.schema?.properties?.operations?.items?.properties?.records;
  if (records?.items?.type === "object" && !records.items.properties) {
    records.items.properties = Object.fromEntries(BASE_RECORD_FIELDS.map((field) => [field, { type: "string" }]));
  }
  return format;
}

/**
 * Starts a loopback-only (`127.0.0.1`) OpenAI-compatible HTTP bridge forwarding to Google's OpenAI-compatible Gemini endpoint.
 * `upstreamBaseUrl` and `fetchImpl` are injectable for automated tests.
 */
export async function startGeminiLoopbackBridge({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  reasoningEffort,
  upstreamBaseUrl = DEFAULT_GEMINI_OPENAI_BASE,
  fetchImpl = globalThis.fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
}) {
  const cleanKey = String(apiKey || "").trim();
  const cleanModel = String(model || "").trim();
  if (!cleanKey) throw new Error("Gemini API key is required for the copilot loopback bridge");
  if (!cleanModel) throw new Error("Gemini model ID is required for the copilot loopback bridge");
  if (typeof fetchImpl !== "function") throw new Error("fetch is required for the copilot loopback bridge");
  const resolvedEffort = reasoningEffort === undefined
    ? defaultReasoningEffortForModel(cleanModel)
    : defaultReasoningEffortForModel(cleanModel, reasoningEffort);

  const upstreamChatUrl = `${upstreamBaseUrl.replace(/\/+$/, "")}/chat/completions`;
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      if (req.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
        sendJson(res, 200, {
          object: "list",
          data: [{ id: cleanModel, object: "model", owned_by: "google" }],
        });
        return;
      }
      if (req.method === "POST" && (pathname === "/v1/chat/completions" || pathname === "/chat/completions")) {
        const rawBody = await readBoundedBody(req, MAX_BRIDGE_REQUEST_BYTES);
        let parsed;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, { error: { message: "invalid JSON request body" } });
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          sendJson(res, 400, { error: { message: "request body must be a JSON object" } });
          return;
        }
        const autoResponseFormat = !parsed.response_format && !parsed.tools ? responseFormatForChatRequest(parsed) : null;
        // Gemini's structured output drops keys of free-form objects, which empties BASE record maps;
        // declare the demo table's fields on the record schema so the model keeps them as keys.
        const isBaseEdit = Array.isArray(parsed.messages) && parsed.messages.some((msg) => msg?.role === "system" && typeof msg.content === "string" && msg.content.includes("편집 모드(BASE)"));
        const baseResponseFormat = isBaseEdit && !parsed.tools
          ? withBaseRecordFields(structuredClone(parsed.response_format || BASE_TURN_RESPONSE_FORMAT))
          : null;
        const acceptHeader = String(req.headers?.accept || "").toLowerCase();
        const wantsStream = parsed.stream === true && acceptHeader.includes("text/event-stream");
        const forwarded = {
          ...parsed,
          model: cleanModel,
          stream: wantsStream,
          ...(resolvedEffort && !parsed.reasoning_effort ? { reasoning_effort: resolvedEffort } : {}),
          ...(baseResponseFormat
            ? { response_format: baseResponseFormat }
            : autoResponseFormat
              ? { response_format: autoResponseFormat }
              : {}),
        };
        const MAX_429_RETRIES = 2;
        let upstream;
        let replyBuf;
        for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt += 1) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(new Error("upstream request timed out")), timeoutMs);
          const onClientClose = () => {
            if (!res.writableEnded) controller.abort(new Error("client disconnected"));
          };
          res.once("close", onClientClose);
          try {
            upstream = await fetchImpl(upstreamChatUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...(wantsStream ? { Accept: "text/event-stream" } : {}),
                Authorization: `Bearer ${cleanKey}`,
              },
              body: JSON.stringify(forwarded),
              signal: controller.signal,
            });
            if (upstream.status === 429 && attempt < MAX_429_RETRIES) {
              await upstream.body?.cancel?.().catch(() => {});
            } else if (
              wantsStream &&
              upstream.ok &&
              String(upstream.headers?.get?.("content-type") || "").toLowerCase().includes("text/event-stream") &&
              upstream.body?.getReader
            ) {
              await pipeBoundedSseStream({
                upstream,
                res,
                secret: cleanKey,
                maxBytes: MAX_BRIDGE_RESPONSE_BYTES,
                signal: controller.signal,
              });
              return;
            } else {
              replyBuf = await readBoundedResponseBody(upstream, MAX_BRIDGE_RESPONSE_BYTES, controller.signal);
            }
          } finally {
            res.off("close", onClientClose);
            clearTimeout(timer);
          }
          if (upstream.status !== 429 || attempt === MAX_429_RETRIES) break;
          const retryAfterSec = Number.parseFloat(upstream.headers?.get?.("retry-after") || "");
          const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(15_000, Math.ceil(retryAfterSec * 1000))
            : Math.min(15_000, 6_000 * (attempt + 1));
          await new Promise((r) => setTimeout(r, waitMs));
        }
        const safeText = scrubSecret(replyBuf.toString("utf8"), cleanKey);
        if (!upstream.ok) {
          let isJson = false;
          try {
            JSON.parse(safeText);
            isJson = true;
          } catch {
            isJson = false;
          }
          if (!isJson) {
            sendJson(res, upstream.status, {
              error: { message: `upstream HTTP ${upstream.status}: ${safeText.replace(/\s+/g, " ").trim().slice(0, 300) || "non-JSON error"}` },
            });
            return;
          }
        }
        const safeBuf = Buffer.from(safeText, "utf8");
        res.writeHead(upstream.status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": safeBuf.byteLength,
          Connection: "close",
        });
        res.end(safeBuf);
        return;
      }
      sendJson(res, 404, { error: { message: `unsupported endpoint: ${req.method} ${pathname}` } });
    } catch (err) {
      if (res.headersSent) {
        res.destroy?.();
        return;
      }
      const status = err?.statusCode === 413 ? 413 : 502;
      sendJson(res, status, { error: { message: scrubSecret(err?.message || "bridge error", cleanKey) } });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  return {
    baseUrl,
    model: cleanModel,
    async stop() {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Prepares a ready-to-use loopback Copilot model endpoint (`{ baseUrl, model, source, stop() }`).
 * Fails closed when neither a Google AI API key nor `EO_COPILOT_BASE_URL` is configured.
 */
export async function startCopilotModelSession({ env = process.env, repoRoot = process.cwd(), allowDotEnv = true, fetchImpl } = {}) {
  const conn = resolveCopilotConnection({ env, repoRoot, allowDotEnv });
  if (!conn) {
    throw new Error(
      "Copilot clip capture requires a real model: set GEMINI_API_KEY (or GOOGLE_API_KEY / GOOGLE_AI_API_KEY) in environment or repo-root .env, " +
      "or set EO_COPILOT_BASE_URL + EO_COPILOT_MODEL for a local loopback server."
    );
  }
  if (conn.mode === "local") {
    return {
      baseUrl: conn.baseUrl,
      model: conn.model,
      source: "local",
      async stop() {},
    };
  }
  const bridge = await startGeminiLoopbackBridge({
    apiKey: conn.apiKey,
    model: conn.model,
    reasoningEffort: conn.reasoningEffort,
    upstreamBaseUrl: conn.upstreamBaseUrl,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return {
    baseUrl: bridge.baseUrl,
    model: bridge.model,
    source: conn.keySource,
    stop: bridge.stop,
  };
}
