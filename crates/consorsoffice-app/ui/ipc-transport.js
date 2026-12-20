(function (host) {
  "use strict";

  // Engine request transport. Every engine call from the page goes through one of three paths, chosen
  // per call: the test hook (`__CONSORSOFFICE_TEST_IPC__`), the desktop shell bridge, or the local
  // HTTP endpoint of the `--serve` preview. Failures are shown next to the control that asked
  // (`reportFailure`) and rethrown as Errors with `reported = true` (callers need not show them again); connection failures also carry `connection = true`.

  const DISCONNECTED_MESSAGE = "연결할 수 없습니다. 앱을 다시 시작해 주세요.";
  const REQUEST_FAILED_MESSAGE = "요청을 처리하지 못했습니다. 다시 시도해 주세요.";
  const REJECTED_PREFIX = "[요청 거부] ";
  const RESULT_TARGETS = Object.freeze({
    convert_document_format: "conv-result-box",
    audit_security: "security-status-text",
    scrub_pii: "pii-result-text",
    run_smart_assistant: "smart-summary-output",
    run_engine_benchmark: "bench-result-box",
  });

  function reportedError(message) {
    const err = new Error(message);
    err.reported = true;
    return err;
  }

  function connectionError(message) {
    const err = reportedError(message);
    err.connection = true;
    return err;
  }

  function isScopedAssistantPayload(command, payload) {
    return command === "run_smart_assistant" && /"action"\s*:\s*"(?:copilot_|compare_documents")/.test(String(payload ?? ""));
  }

  const MAX_SSE_BUFFER_CHARS = 2 * 1024 * 1024;

  function parseSseBlock(block) {
    let eventName = "message";
    const dataLines = [];
    for (const rawLine of block.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || "message";
      } else if (line.startsWith("data:")) {
        const val = line.slice(5);
        dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
      }
    }
    return dataLines.length > 0 ? { event: eventName, data: dataLines.join("\n") } : null;
  }

  function createIpcTransport({ document, desktopBridge }) {
    function reportFailure(command, msg, payload) {
      const feedback = document.getElementById("status-command-feedback");
      if (feedback) feedback.textContent = REJECTED_PREFIX + msg;
      if (isScopedAssistantPayload(command, payload)) return;
      const targetId = RESULT_TARGETS[command];
      const target = targetId ? document.getElementById(targetId) : null;
      if (target) target.textContent = REJECTED_PREFIX + msg;
    }

    function isHttpAvailable() {
      const proto = host.location?.protocol;
      return (proto === "http:" || proto === "https:") && typeof host.fetch === "function";
    }

    async function consumeHttpSse(resp, command, payload, onPiece) {
      const reader = resp.body.getReader();
      const decoder = new host.TextDecoder("utf-8");
      let buffer = "";
      let pendingCr = false;
      let finalResult;
      let hasResult = false;
      const appendDecoded = (rawChunk, isFinal) => {
        let chunk = rawChunk;
        if (pendingCr) {
          pendingCr = false;
          chunk = chunk.startsWith("\n") ? "\n" + chunk.slice(1) : "\n" + chunk;
        }
        if (!isFinal && chunk.endsWith("\r")) {
          pendingCr = true;
          chunk = chunk.slice(0, -1);
        }
        buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      };
      const handleBlock = (block) => {
        const msg = parseSseBlock(block);
        if (!msg) return;
        if (msg.event === "piece") {
          if (typeof onPiece !== "function") return;
          try {
            onPiece(JSON.parse(msg.data));
          } catch {
            // Ignore malformed piece; final result remains authoritative.
          }
          return;
        }
        if (msg.event === "result") {
          try {
            finalResult = JSON.parse(msg.data);
            hasResult = true;
          } catch {
            reportFailure(command, REQUEST_FAILED_MESSAGE, payload);
            throw reportedError(REQUEST_FAILED_MESSAGE);
          }
          return;
        }
        if (msg.event === "error") {
          let errMsg = REQUEST_FAILED_MESSAGE;
          try {
            const parsed = JSON.parse(msg.data);
            errMsg = parsed.error || parsed.message || errMsg;
          } catch {
            if (msg.data) errMsg = msg.data;
          }
          reportFailure(command, errMsg, payload);
          throw reportedError(errMsg);
        }
      };
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (value && value.byteLength > 0) {
            appendDecoded(decoder.decode(value, { stream: !done }), done);
            if (buffer.length > MAX_SSE_BUFFER_CHARS) {
              await reader.cancel().catch(() => {});
              reportFailure(command, REQUEST_FAILED_MESSAGE, payload);
              throw reportedError(REQUEST_FAILED_MESSAGE);
            }
          } else if (done) {
            appendDecoded(decoder.decode(), true);
          }
          let sep = buffer.indexOf("\n\n");
          while (sep !== -1) {
            const block = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            handleBlock(block);
            sep = buffer.indexOf("\n\n");
          }
          if (done) break;
        }
        if (buffer.trim()) handleBlock(buffer);
      } finally {
        reader.releaseLock();
      }
      if (!hasResult) {
        reportFailure(command, REQUEST_FAILED_MESSAGE, payload);
        throw reportedError(REQUEST_FAILED_MESSAGE);
      }
      return finalResult;
    }

    async function invokeHttp(command, payload, options) {
      const wantsStream = typeof options?.stream?.onPiece === "function";
      const headers = {
        "Content-Type": "application/json",
        // Marks the request as the page's own: a script on another origin cannot add this header
        // without a CORS preflight, which the local server never answers.
        "X-ConsorsOffice-Ipc": "1",
      };
      if (wantsStream) headers.Accept = "text/event-stream, application/json";
      let resp;
      try {
        resp = await host.fetch("/api/ipc", {
          method: "POST",
          headers,
          body: JSON.stringify({ command, payload: String(payload ?? "") }),
        });
      } catch {
        reportFailure(command, DISCONNECTED_MESSAGE, payload);
        throw connectionError(DISCONNECTED_MESSAGE);
      }
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const msg = errBody.error || errBody.message || REQUEST_FAILED_MESSAGE + " (" + resp.status + ")";
        reportFailure(command, msg, payload);
        throw reportedError(msg);
      }
      const contentType = String(resp.headers?.get?.("content-type") || "").toLowerCase();
      if (contentType.includes("text/event-stream") && resp.body && typeof resp.body.getReader === "function") {
        return consumeHttpSse(resp, command, payload, options?.stream?.onPiece);
      }
      return await resp.json();
    }

    // Runs one transport and shows its failure.
    async function viaTransport(command, payload, run) {
      try {
        return await run();
      } catch (err) {
        const msg = err?.message || String(err);
        reportFailure(command, msg, payload);
        throw reportedError(msg);
      }
    }

    // Desktop shell streams over Tauri IPC channels; `--serve` HTTP preview streams over SSE (`POST /api/ipc`).
    function canStream() {
      if (typeof host.__CONSORSOFFICE_TEST_IPC__ === "function") return host.__CONSORSOFFICE_TEST_IPC__.streaming === true;
      if (desktopBridge.isAvailable()) return desktopBridge.canStream?.() === true;
      return isHttpAvailable() && typeof host.TextDecoder === "function";
    }

    // `options.stream = { onPiece }` asks for the model's text pieces while the request runs; the answer itself still arrives whole.
    async function invokeIpc(command, payload, options) {
      if (typeof host.__CONSORSOFFICE_TEST_IPC__ === "function") {
        return viaTransport(command, payload, async () => {
          const raw = await host.__CONSORSOFFICE_TEST_IPC__(command, payload, options);
          return typeof raw === "string" ? JSON.parse(raw) : raw;
        });
      }
      if (desktopBridge.isAvailable()) {
        return viaTransport(command, payload, () => desktopBridge.invokeIpc(command, payload, options));
      }
      if (isHttpAvailable()) {
        return invokeHttp(command, payload, options);
      }
      reportFailure(command, DISCONNECTED_MESSAGE, payload);
      throw connectionError(DISCONNECTED_MESSAGE);
    }

    return { invokeIpc, canStream };
  }

  host.__CONSORSOFFICE_CREATE_IPC_TRANSPORT__ = createIpcTransport;
  host.__CONSORSOFFICE_IPC_TRANSPORT_UTILS__ = { DISCONNECTED_MESSAGE, REQUEST_FAILED_MESSAGE, REJECTED_PREFIX };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
