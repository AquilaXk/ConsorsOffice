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
  const APPROVAL_TIERS = Object.freeze(["allow", "ask", "deny"]);
  const APPROVAL_TIER_LABELS = Object.freeze({ allow: "허용", ask: "확인", deny: "차단" });

  function normalizeApprovalTier(raw) {
    const t = String(raw || "").trim().toLowerCase();
    return APPROVAL_TIERS.includes(t) ? t : "ask";
  }

  function createCopilotMcpClient({ invokeIpc, onNotify, onRequestApproval } = {}) {
    const bridge = () => host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    let byName = new Map();
    let cachedList = [];
    let loaded = false;
    const localTiers = new Map();

    function isAvailable() {
      const b = bridge();
      return Boolean(b?.isAvailable?.() && b?.mcpClient?.status && b?.mcpClient?.call);
    }

    function canInvokeDesktopMcpIpc() {
      if (typeof invokeIpc !== "function") return false;
      const b = bridge();
      if (b && typeof b.isAvailable === "function" && !b.isAvailable()) return false;
      return true;
    }

    function tierKey(serverId, toolName) {
      return `${String(serverId || "")}:${String(toolName || "")}`;
    }

    function normalizeToolsPayload(rawTools) {
      const tools = [];
      const next = new Map();
      for (const tool of (Array.isArray(rawTools) ? rawTools : []).slice(0, MAX_CLIENT_TOOLS)) {
        const name = String(tool?.name || "").trim();
        const serverId = String(tool?.serverId || "").trim();
        const toolName = String(tool?.toolName || "").trim();
        if (!CLIENT_TOOL_RE.test(name) || !serverId || !toolName || next.has(name)) continue;
        const rawSchema = tool?.inputSchema;
        const inputSchema = rawSchema && typeof rawSchema === "object" && !Array.isArray(rawSchema)
          ? rawSchema
          : { type: "object", properties: {} };
        const key = tierKey(serverId, toolName);
        const approvalTier = localTiers.has(key)
          ? localTiers.get(key)
          : normalizeApprovalTier(tool?.approvalTier);
        const entry = {
          name,
          serverId,
          toolName,
          title: String(tool?.title || toolName),
          description: String(tool?.description || ""),
          approvalTier,
          inputSchema,
        };
        next.set(name, entry);
        tools.push(entry);
      }
      byName = next;
      cachedList = tools;
      return tools;
    }

    async function refresh({ force = true } = {}) {
      if (!force && loaded) return [...cachedList];
      byName = new Map();
      cachedList = [];
      loaded = true;
      let raw = null;
      if (force && canInvokeDesktopMcpIpc()) {
        try {
          const res = await invokeIpc(
            "run_smart_assistant",
            JSON.stringify({ action: "copilot_mcp_list_tools", refresh: true }),
          );
          const parsed = typeof res === "string" ? JSON.parse(res) : res;
          if (parsed && Array.isArray(parsed.tools)) raw = parsed;
        } catch {
          raw = null;
        }
      }
      if (!raw && isAvailable()) {
        try {
          raw = await bridge().mcpClient.status({ refresh: Boolean(force) });
        } catch {
          raw = null;
        }
      } else if (!raw && canInvokeDesktopMcpIpc()) {
        try {
          const res = await invokeIpc(
            "run_smart_assistant",
            JSON.stringify({ action: "copilot_mcp_list_tools", refresh: Boolean(force) }),
          );
          raw = typeof res === "string" ? JSON.parse(res) : res;
        } catch {
          raw = null;
        }
      }
      if (!raw || (raw.status !== "ok" && !Array.isArray(raw.tools)) || !Array.isArray(raw.tools)) return [];
      return normalizeToolsPayload(raw.tools);
    }

    async function requestTools({ refresh: forceRefresh = false } = {}) {
      const tools = await refresh({ force: Boolean(forceRefresh) });
      return tools
        .filter((t) => t.approvalTier !== "deny")
        .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    }

    function listCachedTools() {
      return cachedList.map((t) => ({ ...t }));
    }

    function getApprovalTier(name) {
      const entry = byName.get(String(name || ""));
      return entry ? entry.approvalTier : "ask";
    }

    async function setApprovalTier(serverId, toolName, tier) {
      const cleanTier = normalizeApprovalTier(tier);
      const sId = String(serverId || "").trim();
      const tName = String(toolName || "").trim();
      if (!sId || !tName) throw new Error("MCP 도구 식별자가 올바르지 않습니다.");
      if (typeof invokeIpc === "function") {
        const res = await invokeIpc(
          "run_smart_assistant",
          JSON.stringify({ action: "copilot_mcp_approval_set", serverId: sId, toolName: tName, tier: cleanTier }),
        );
        const parsed = typeof res === "string" ? JSON.parse(res) : res;
        if (parsed && (parsed.ok === false || parsed.status === "error")) {
          throw new Error(String(parsed.error || parsed.message || "MCP 도구 승인 등급을 변경하지 못했습니다."));
        }
      }
      localTiers.set(tierKey(sId, tName), cleanTier);
      for (const entry of byName.values()) {
        if (entry.serverId === sId && entry.toolName === tName) {
          entry.approvalTier = cleanTier;
        }
      }
      return { serverId: sId, toolName: tName, tier: cleanTier };
    }

    async function callTool(nameOrCall, args) {
      const name = typeof nameOrCall === "string" ? nameOrCall : String(nameOrCall?.name || "");
      const callArgs = nameOrCall && typeof nameOrCall === "object" && nameOrCall.arguments !== undefined
        ? nameOrCall.arguments
        : (args || {});
      if (!loaded) await refresh({ force: false });
      const entry = byName.get(name);
      if (!entry) {
        throw new Error("사용할 수 있는 로컬 MCP 도구가 아닙니다.");
      }
      if (entry.approvalTier === "deny") {
        throw new Error("차단된 로컬 MCP 도구입니다: " + entry.toolName);
      }
      if (entry.approvalTier === "ask" && typeof onRequestApproval === "function") {
        const approved = await onRequestApproval({ ...entry, arguments: callArgs });
        if (!approved) {
          throw new Error("사용자가 로컬 MCP 도구 호출을 거부했습니다: " + entry.toolName);
        }
        await setApprovalTier(entry.serverId, entry.toolName, "allow");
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

    async function getPoolStatus() {
      if (typeof invokeIpc !== "function") return null;
      try {
        const res = await invokeIpc(
          "run_smart_assistant",
          JSON.stringify({ action: "copilot_mcp_pool_status" }),
        );
        const parsed = typeof res === "string" ? JSON.parse(res) : res;
        if (!parsed || typeof parsed !== "object") return null;
        return {
          activeServers: Number(parsed.activeServers || 0),
          cachedToolsCount: Number(parsed.cachedToolsCount || 0),
          idleTtlSecs: Number(parsed.idleTtlSecs || 0),
        };
      } catch {
        return null;
      }
    }

    return { isAvailable, refresh, requestTools, listCachedTools, getApprovalTier, setApprovalTier, getPoolStatus, callTool };
  }

  function createCopilotMcpUi({ document, invokeIpc, mcpClient, onNotify } = {}) {
    const byId = (id) => document.getElementById(id);
    const bridge = () => host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    let info = DEFAULT_INFO;
    let targets = DEFAULT_TARGETS.map((t) => ({ ...t }));
    let externalTools = [];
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
      renderExternalApprovalList();
    }

    function renderExternalApprovalList() {
      const rowEl = byId("copilot-mcp-approvals-row");
      const listEl = byId("copilot-mcp-approvals-list");
      if (!rowEl || !listEl) return;
      rowEl.hidden = externalTools.length === 0;
      if (externalTools.length === 0) {
        listEl.replaceChildren();
        return;
      }
      const items = externalTools.map((tool) => {
        const item = document.createElement("div");
        item.className = "dialog-row";
        const label = document.createElement("span");
        label.textContent = `${tool.toolName} (${APPROVAL_TIER_LABELS[tool.approvalTier] || "확인"})`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dialog-btn";
        btn.disabled = busy;
        const nextTier = APPROVAL_TIERS[(APPROVAL_TIERS.indexOf(tool.approvalTier) + 1) % APPROVAL_TIERS.length];
        btn.textContent = APPROVAL_TIER_LABELS[tool.approvalTier] || "확인";
        btn.dataset.mcpServerId = tool.serverId;
        btn.dataset.mcpToolName = tool.toolName;
        btn.dataset.mcpTier = tool.approvalTier;
        btn.addEventListener("click", async () => {
          if (!mcpClient?.setApprovalTier || busy) return;
          busy = true;
          renderDialog();
          try {
            await mcpClient.setApprovalTier(tool.serverId, tool.toolName, nextTier);
            tool.approvalTier = nextTier;
            setStatus(`${tool.toolName}: ${APPROVAL_TIER_LABELS[nextTier]}`);
          } catch (err) {
            setStatus(String(err?.message || "승인 등급을 변경하지 못했습니다."));
          } finally {
            busy = false;
            renderDialog();
          }
        });
        item.appendChild(label);
        item.appendChild(btn);
        return item;
      });
      listEl.replaceChildren(...items);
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
      if (mcpClient?.refresh) {
        try {
          externalTools = await mcpClient.refresh({ force: true });
        } catch {
          externalTools = [];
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
    APPROVAL_TIERS,
    APPROVAL_TIER_LABELS,
    buildClientConfigJson,
    createCopilotMcpUi,
    createCopilotMcpClient,
    isClientToolName: (name) => CLIENT_TOOL_RE.test(String(name || "")),
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
