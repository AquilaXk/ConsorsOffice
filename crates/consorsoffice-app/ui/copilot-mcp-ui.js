// ConsorsOffice 내장 MCP 서버(stdio) 도구 목록 조회 및 외부 AI 앱 원클릭 등록 대화상자 (PD-540).

(function (host) {
  "use strict";

  const DEFAULT_TARGETS = Object.freeze([
    { id: "user_mcp_config", label: "사용자 표준 MCP 설정", registered: false, exists: false },
    { id: "app_mcp_profile", label: "로컬 앱 MCP 프로필", registered: false, exists: false },
  ]);

  const DEFAULT_INFO = Object.freeze({
    serverName: "consorsoffice",
    protocolVersion: "2025-03-26",
    command: "consorsoffice-app",
    args: ["--mcp"],
    toolCount: 7,
    tools: [
      { name: "inspect_document", description: "문서·시트·슬라이드·HWP·PDF 파일의 구조와 요약 정보를 읽는다." },
      { name: "read_doc_blocks", description: "지정 범위의 문단을 추가로 읽는다." },
      { name: "read_sheet_range", description: "지정한 셀 범위의 수식과 값을 읽는다." },
      { name: "find_sheet_cells", description: "시트에서 검색어가 들어 있는 셀을 찾는다." },
      { name: "search_pdf_pages", description: "PDF 전체 쪽에서 검색어가 있는 쪽과 발췌문을 찾는다." },
      { name: "read_base_records", description: "현재 베이스 테이블의 레코드를 오프셋과 검색어로 추가 조회한다." },
      { name: "read_slides", description: "지정한 번호부터 슬라이드의 제목·항목·노트·개체를 모두 읽는다. 문맥에는 활성 슬라이드만 자세히 있다." },
    ],
  });

  function buildClientConfigJson(info) {
    const name = String(info?.serverName || DEFAULT_INFO.serverName);
    const command = String(info?.command || DEFAULT_INFO.command);
    const args = Array.isArray(info?.args) && info.args.length > 0
      ? info.args.map((a) => String(a))
      : ["--mcp"];
    return JSON.stringify({
      mcpServers: {
        [name]: {
          command,
          args,
        },
      },
    }, null, 2);
  }

  const MAX_CLIENT_TOOLS = 32;
  const CLIENT_TOOL_RE = /^mcp__[A-Za-z0-9_]{1,16}__[A-Za-z0-9_-]{1,45}$/;

  function createCopilotMcpClient({ onNotify } = {}) {
    const bridge = () => host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    let byName = new Map();
    let loaded = false;

    function isAvailable() {
      const b = bridge();
      return Boolean(b?.isAvailable?.() && b?.mcpClient?.status && b?.mcpClient?.call);
    }

    async function refresh() {
      byName = new Map();
      loaded = true;
      if (!isAvailable()) return [];
      let raw;
      try {
        raw = await bridge().mcpClient.status();
      } catch {
        return [];
      }
      if (!raw || raw.status !== "ok" || !Array.isArray(raw.tools)) return [];
      const tools = [];
      const next = new Map();
      for (const tool of raw.tools.slice(0, MAX_CLIENT_TOOLS)) {
        const name = String(tool?.name || "").trim();
        const serverId = String(tool?.serverId || "").trim();
        const toolName = String(tool?.toolName || "").trim();
        if (!CLIENT_TOOL_RE.test(name) || !serverId || !toolName || next.has(name)) continue;
        const rawSchema = tool?.inputSchema;
        const inputSchema = rawSchema && typeof rawSchema === "object" && !Array.isArray(rawSchema)
          ? rawSchema
          : { type: "object", properties: {} };
        const entry = {
          name,
          serverId,
          toolName,
          title: String(tool?.title || toolName),
          description: String(tool?.description || ""),
          inputSchema,
        };
        next.set(name, entry);
        tools.push(entry);
      }
      byName = next;
      return tools;
    }

    async function requestTools() {
      const tools = await refresh();
      return tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    }

    async function callTool(nameOrCall, args) {
      const name = typeof nameOrCall === "string" ? nameOrCall : String(nameOrCall?.name || "");
      const callArgs = nameOrCall && typeof nameOrCall === "object" && nameOrCall.arguments !== undefined
        ? nameOrCall.arguments
        : (args || {});
      if (!loaded) await refresh();
      const entry = byName.get(name);
      if (!entry) {
        throw new Error("사용할 수 있는 로컬 MCP 도구가 아닙니다.");
      }
      if (!isAvailable()) {
        throw new Error("로컬 MCP 클라이언트를 연결할 수 없습니다.");
      }
      try {
        const res = await bridge().mcpClient.call(entry.serverId, entry.toolName, callArgs);
        const text = String(res?.text ?? "");
        if (res?.isError) {
          return { text: text || "로컬 MCP 도구가 오류를 반환했습니다.", isError: true };
        }
        return { text, isError: false };
      } catch (err) {
        const message = String(err?.message || "로컬 MCP 도구 호출에 실패했습니다.");
        onNotify?.(message);
        throw new Error(message);
      }
    }

    return { isAvailable, refresh, requestTools, callTool };
  }

  function createCopilotMcpUi({ document, invokeIpc, onNotify } = {}) {
    const byId = (id) => document.getElementById(id);
    const bridge = () => host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    let info = DEFAULT_INFO;
    let targets = DEFAULT_TARGETS.map((t) => ({ ...t }));
    let busy = false;

    function isDesktopRegisterAvailable() {
      const b = bridge();
      return Boolean(b?.isAvailable?.() && b?.mcpRegister?.apply && b?.mcpRegister?.status);
    }

    function selectedTarget() {
      const sel = byId("copilot-mcp-target");
      const id = sel?.value || targets[0]?.id || "user_mcp_config";
      return targets.find((t) => t.id === id) || targets[0];
    }

    function setStatus(text) {
      const el = byId("copilot-mcp-status");
      if (el) el.textContent = String(text || "");
    }

    function renderDialog() {
      const summaryEl = byId("copilot-mcp-summary");
      const toolsEl = byId("copilot-mcp-tools");
      const configEl = byId("copilot-mcp-config");
      const targetSelect = byId("copilot-mcp-target");
      const regBtn = byId("btn-copilot-mcp-register");
      const copyBtn = byId("btn-copilot-mcp-copy");

      const toolList = Array.isArray(info.tools) ? info.tools : [];
      if (summaryEl) {
        summaryEl.textContent = `${info.serverName} · stdio · 도구 ${toolList.length}개 · JSON Schema 검증`;
      }
      if (toolsEl) {
        toolsEl.textContent = toolList.map((t) => t.name).join(", ");
      }
      if (configEl) {
        configEl.value = buildClientConfigJson(info);
      }
      if (targetSelect) {
        const prev = targetSelect.value;
        const opts = targets.map((t) => {
          const opt = document.createElement("option");
          opt.value = t.id;
          opt.textContent = t.registered ? `${t.label} (등록됨)` : t.label;
          return opt;
        });
        targetSelect.replaceChildren(...opts);
        if (prev && targets.some((t) => t.id === prev)) targetSelect.value = prev;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(targetSelect);
      }
      const cur = selectedTarget();
      const desktopMode = isDesktopRegisterAvailable();
      if (regBtn) {
        regBtn.disabled = busy;
        regBtn.textContent = desktopMode
          ? (cur?.registered ? "등록 해제" : "원클릭 등록")
          : "원클릭 설정 복사";
        regBtn.dataset.mcpAction = desktopMode ? (cur?.registered ? "unregister" : "register") : "copy";
      }
      if (copyBtn) {
        copyBtn.hidden = !desktopMode;
        copyBtn.disabled = busy;
      }
    }

    async function refreshState() {
      busy = true;
      renderDialog();
      try {
        if (typeof invokeIpc === "function") {
          const raw = await invokeIpc("run_smart_assistant", JSON.stringify({ action: "copilot_mcp_info" }));
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (parsed && parsed.status === "ok" && Array.isArray(parsed.tools)) {
            info = parsed;
          }
        }
      } catch {
        info = DEFAULT_INFO;
      }
      if (isDesktopRegisterAvailable()) {
        try {
          const snap = await bridge().mcpRegister.status();
          if (snap && Array.isArray(snap.targets) && snap.targets.length > 0) {
            targets = snap.targets.map((t) => ({
              id: String(t.id),
              label: String(t.label),
              registered: Boolean(t.registered),
              exists: Boolean(t.exists),
            }));
          }
        } catch (err) {
          setStatus(String(err?.message || "MCP 등록 상태를 확인하지 못했습니다."));
        }
      }
      busy = false;
      renderDialog();
    }

    async function copyConfigJson() {
      const text = buildClientConfigJson(info);
      const clipboard = document.defaultView?.navigator?.clipboard;
      try {
        if (clipboard?.writeText) {
          await clipboard.writeText(text);
          setStatus("MCP 설정 JSON을 복사했습니다.");
          onNotify?.("MCP 설정 JSON을 복사했습니다");
          return true;
        }
      } catch {
        // Fallback status below.
      }
      setStatus("클립보드에 복사하지 못했습니다.");
      return false;
    }

    async function handleRegisterClick() {
      if (busy) return;
      if (!isDesktopRegisterAvailable()) {
        await copyConfigJson();
        return;
      }
      const cur = selectedTarget();
      if (!cur) return;
      const action = cur.registered ? "unregister" : "register";
      busy = true;
      renderDialog();
      setStatus(action === "register" ? "MCP 서버 등록 중…" : "MCP 서버 등록 해제 중…");
      try {
        const snap = await bridge().mcpRegister.apply(cur.id, action);
        if (snap && Array.isArray(snap.targets) && snap.targets.length > 0) {
          targets = snap.targets.map((t) => ({
            id: String(t.id),
            label: String(t.label),
            registered: Boolean(t.registered),
            exists: Boolean(t.exists),
          }));
        }
        const doneText = action === "register"
          ? `${cur.label}에 MCP 서버를 등록했습니다.`
          : `${cur.label}에서 MCP 서버 등록을 해제했습니다.`;
        setStatus(doneText);
        onNotify?.(doneText);
      } catch (err) {
        setStatus(String(err?.message || "MCP 서버 등록에 실패했습니다."));
      } finally {
        busy = false;
        renderDialog();
      }
    }

    function openDialog() {
      const dlg = byId("copilot-mcp-dialog");
      if (!dlg) return;
      setStatus("");
      renderDialog();
      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.open = true;
      }
      void refreshState();
    }

    function closeDialog() {
      const dlg = byId("copilot-mcp-dialog");
      if (!dlg) return;
      if (typeof dlg.close === "function") dlg.close();
      else dlg.open = false;
    }

    function bind() {
      byId("btn-copilot-mcp")?.addEventListener("click", () => openDialog());
      const bindMcpDialog = () => {
        byId("copilot-mcp-target")?.addEventListener("change", () => renderDialog());
        byId("btn-copilot-mcp-register")?.addEventListener("click", () => void handleRegisterClick());
        byId("btn-copilot-mcp-copy")?.addEventListener("click", () => void copyConfigJson());
        byId("btn-copilot-mcp-close")?.addEventListener("click", () => closeDialog());
        const dlg = byId("copilot-mcp-dialog");
        if (dlg) {
          for (const closeBtn of dlg.querySelectorAll("[data-dialog-close]")) {
            closeBtn.addEventListener("click", () => closeDialog());
          }
        }
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("copilot-mcp-dialog", bindMcpDialog, document);
      else bindMcpDialog();
    }

    return {
      bind,
      openDialog,
      closeDialog,
      refreshState,
      buildClientConfigJson: () => buildClientConfigJson(info),
    };
  }

  host.__CONSORSOFFICE_COPILOT_MCP_UI__ = Object.freeze({
    DEFAULT_INFO,
    DEFAULT_TARGETS,
    buildClientConfigJson,
    createCopilotMcpUi,
    createCopilotMcpClient,
    isClientToolName: (name) => CLIENT_TOOL_RE.test(String(name || "")),
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
